#import <Cocoa/Cocoa.h>
#import <dispatch/dispatch.h>
#import <errno.h>
#import <fcntl.h>
#import <netinet/in.h>
#import <signal.h>
#import <sys/socket.h>
#import <sys/time.h>
#import <unistd.h>

static const uint16_t kHelperPort = 39217;
static const NSUInteger kMaxClients = 32;

static BOOL egd_send_all(int fd, const void *bytes, size_t length) {
    const uint8_t *cursor = (const uint8_t *)bytes;
    size_t remaining = length;
    while (remaining > 0) {
        ssize_t sent = send(fd, cursor, remaining, 0);
        if (sent < 0 && errno == EINTR) {
            continue;
        }
        if (sent <= 0) {
            return NO;
        }
        cursor += sent;
        remaining -= (size_t)sent;
    }
    return YES;
}

static BOOL egd_is_loopback_host(NSString *raw) {
    NSString *trimmed = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmed.length == 0) return NO;
    const char *utf8 = trimmed.UTF8String;
    if (!utf8) return NO;
    for (const unsigned char *p = (const unsigned char *)utf8; *p; p++) {
        if (*p <= 0x20 || *p == 0x7f || *p == '@' || *p == '/') return NO;
    }
    NSString *name = trimmed;
    NSString *portStr = nil;
    if ([trimmed hasPrefix:@"[::1]"]) {
        NSString *rest = [trimmed substringFromIndex:5];
        if (rest.length == 0) {
            name = @"[::1]";
        } else if ([rest hasPrefix:@":"]) {
            name = @"[::1]";
            portStr = [rest substringFromIndex:1];
        } else {
            return NO;
        }
    } else {
        NSRange colon = [trimmed rangeOfString:@":"];
        if (colon.location != NSNotFound) {
            name = [trimmed substringToIndex:colon.location];
            portStr = [trimmed substringFromIndex:colon.location + 1];
        }
    }
    if (portStr != nil) {
        if (portStr.length == 0 || portStr.length > 5) return NO;
        long portVal = 0;
        for (NSUInteger i = 0; i < portStr.length; i++) {
            unichar ch = [portStr characterAtIndex:i];
            if (ch < '0' || ch > '9') return NO;
            portVal = portVal * 10 + (ch - '0');
        }
        if (portVal <= 0 || portVal > 65535) return NO;
    }
    NSString *lower = name.lowercaseString;
    return [lower isEqualToString:@"localhost"] || [lower isEqualToString:@"127.0.0.1"] || [lower isEqualToString:@"[::1]"];
}

static BOOL egd_is_allowed_origin(NSString *raw) {
    NSString *trimmed = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (trimmed.length == 0) return NO;
    const char *utf8 = trimmed.UTF8String;
    if (!utf8) return NO;
    for (const unsigned char *p = (const unsigned char *)utf8; *p; p++) {
        if (*p <= 0x20 || *p == 0x7f) return NO;
    }
    if ([trimmed hasPrefix:@"http://"]) {
        return egd_is_loopback_host([trimmed substringFromIndex:7]);
    }
    for (NSString *prefix in @[@"chrome://", @"resource://", @"moz-extension://"]) {
        if ([trimmed hasPrefix:prefix]) {
            NSString *rest = [trimmed substringFromIndex:prefix.length];
            return rest.length > 0 && [rest rangeOfString:@"/"].location == NSNotFound &&
                   [rest rangeOfString:@"@"].location == NSNotFound && [rest rangeOfString:@".."].location == NSNotFound;
        }
    }
    return NO;
}

static BOOL egd_validate_headers(NSString *request, NSString **outRequestLine, NSString **outAllowedOrigin) {
    NSRange sep = [request rangeOfString:@"\r\n\r\n"];
    NSString *headerBlock = (sep.location != NSNotFound) ? [request substringToIndex:sep.location] : request;
    NSArray<NSString *> *lines = [headerBlock componentsSeparatedByString:@"\r\n"];
    if (lines.count == 0) return NO;
    *outRequestLine = lines[0];
    *outAllowedOrigin = nil;
    NSUInteger hostCount = 0;
    NSUInteger originCount = 0;
    for (NSUInteger i = 1; i < lines.count; i++) {
        NSString *line = lines[i];
        NSRange colon = [line rangeOfString:@":"];
        if (colon.location == NSNotFound) continue;
        NSString *name = [[line substringToIndex:colon.location] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]].lowercaseString;
        NSString *val = [[line substringFromIndex:colon.location + 1] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceCharacterSet]];
        if ([name isEqualToString:@"host"]) {
            hostCount++;
            if (hostCount > 1 || !egd_is_loopback_host(val)) return NO;
        } else if ([name isEqualToString:@"origin"]) {
            originCount++;
            if (originCount > 1 || !egd_is_allowed_origin(val)) return NO;
            *outAllowedOrigin = val;
        }
    }
    return YES;
}

static void egd_send_response(int fd, NSString *status, NSString *contentType, NSString *body, NSString *allowedOrigin) {
    NSString *cors = allowedOrigin ? [NSString stringWithFormat:@"Access-Control-Allow-Origin: %@\r\nVary: Origin\r\n", allowedOrigin] : @"";
    NSData *bodyData = [body dataUsingEncoding:NSUTF8StringEncoding];
    NSString *response = [NSString stringWithFormat:
        @"HTTP/1.1 %@\r\n"
         "Content-Type: %@\r\n"
         "Content-Length: %lu\r\n"
         "%@"
         "Connection: close\r\n"
         "\r\n"
         "%@",
         status,
         contentType,
         (unsigned long)bodyData.length,
         cors,
         body];
    NSData *respData = [response dataUsingEncoding:NSUTF8StringEncoding];
    if (respData) {
        egd_send_all(fd, respData.bytes, respData.length);
    }
}

static NSArray<NSString *> *egd_phase_names(NSEventPhase phase) {
    NSMutableArray<NSString *> *names = [NSMutableArray array];
    if (phase & NSEventPhaseMayBegin) [names addObject:@"mayBegin"];
    if (phase & NSEventPhaseBegan) [names addObject:@"began"];
    if (phase & NSEventPhaseStationary) [names addObject:@"stationary"];
    if (phase & NSEventPhaseChanged) [names addObject:@"changed"];
    if (phase & NSEventPhaseEnded) [names addObject:@"ended"];
    if (phase & NSEventPhaseCancelled) [names addObject:@"cancelled"];
    return names;
}

@interface EGDGestureServer : NSObject
@property(nonatomic, assign) int listenFD;
@property(nonatomic, strong) NSMutableArray<NSNumber *> *clients;
@property(nonatomic, strong) dispatch_source_t acceptSource;
@property(nonatomic, strong) dispatch_source_t keepAliveTimer;
- (BOOL)start;
- (void)broadcastJSON:(NSDictionary *)payload;
@end

@implementation EGDGestureServer

- (instancetype)init {
    self = [super init];
    if (self) {
        _listenFD = -1;
        _clients = [NSMutableArray array];
    }
    return self;
}

- (BOOL)start {
    signal(SIGPIPE, SIG_IGN);
    self.listenFD = socket(AF_INET, SOCK_STREAM, 0);
    if (self.listenFD < 0) return NO;

    int reuse = 1;
    setsockopt(self.listenFD, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
    fcntl(self.listenFD, F_SETFL, O_NONBLOCK);

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_len = sizeof(addr);
    addr.sin_family = AF_INET;
    addr.sin_port = htons(kHelperPort);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);

    if (bind(self.listenFD, (struct sockaddr *)&addr, sizeof(addr)) < 0) {
        close(self.listenFD);
        self.listenFD = -1;
        return NO;
    }
    if (listen(self.listenFD, 16) < 0) {
        close(self.listenFD);
        self.listenFD = -1;
        return NO;
    }

    self.acceptSource = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, self.listenFD, 0, dispatch_get_main_queue());
    __weak typeof(self) weakSelf = self;
    dispatch_source_set_event_handler(self.acceptSource, ^{
        [weakSelf acceptPendingClients];
    });
    dispatch_source_set_cancel_handler(self.acceptSource, ^{
        if (weakSelf.listenFD >= 0) close(weakSelf.listenFD);
    });
    dispatch_resume(self.acceptSource);

    self.keepAliveTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
    dispatch_source_set_timer(self.keepAliveTimer, dispatch_time(DISPATCH_TIME_NOW, 10ull * NSEC_PER_SEC), 10ull * NSEC_PER_SEC, 1ull * NSEC_PER_SEC);
    dispatch_source_set_event_handler(self.keepAliveTimer, ^{
        [weakSelf sendKeepAlive];
    });
    dispatch_resume(self.keepAliveTimer);

    NSLog(@"[egdesk-gesture-helper] listening on http://127.0.0.1:%d", kHelperPort);
    return YES;
}

- (void)acceptPendingClients {
    while (true) {
        int clientFD = accept(self.listenFD, NULL, NULL);
        if (clientFD < 0) break;
        [self handleClient:clientFD];
    }
}

- (void)handleClient:(int)clientFD {
    // On macOS/BSD, accepted sockets inherit O_NONBLOCK from listenFD. Clear it before blocking
    // request recv() (bounded by SO_RCVTIMEO) so requests do not spuriously fail with EAGAIN.
    int fl = fcntl(clientFD, F_GETFL, 0);
    if (fl >= 0 && (fl & O_NONBLOCK)) {
        fcntl(clientFD, F_SETFL, fl & ~O_NONBLOCK);
    }
    int noSigPipe = 1;
    setsockopt(clientFD, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, sizeof(noSigPipe));
    struct timeval rcvTimeout = { .tv_sec = 5, .tv_usec = 0 };
    struct timeval sndTimeout = { .tv_sec = 1, .tv_usec = 0 };
    setsockopt(clientFD, SOL_SOCKET, SO_RCVTIMEO, &rcvTimeout, sizeof(rcvTimeout));
    setsockopt(clientFD, SOL_SOCKET, SO_SNDTIMEO, &sndTimeout, sizeof(sndTimeout));

    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
        char buffer[8192];
        ssize_t readCount = -1;
        do {
            readCount = recv(clientFD, buffer, sizeof(buffer) - 1, 0);
        } while (readCount < 0 && errno == EINTR);
        if (readCount <= 0) {
            close(clientFD);
            return;
        }
        buffer[readCount] = '\0';
        NSString *request = [NSString stringWithUTF8String:buffer];
        if (!request) {
            egd_send_response(clientFD, @"400 Bad Request", @"text/plain; charset=utf-8", @"Bad request\n", nil);
            close(clientFD);
            return;
        }
        NSString *requestLine = nil;
        NSString *allowedOrigin = nil;
        if (!egd_validate_headers(request, &requestLine, &allowedOrigin)) {
            egd_send_response(clientFD, @"403 Forbidden", @"text/plain; charset=utf-8", @"Forbidden\n", nil);
            close(clientFD);
            return;
        }
        if ([requestLine hasPrefix:@"GET /events "]) {
            NSString *cors = allowedOrigin ? [NSString stringWithFormat:@"Access-Control-Allow-Origin: %@\r\nVary: Origin\r\n", allowedOrigin] : @"";
            NSString *headers = [NSString stringWithFormat:
                @"HTTP/1.1 200 OK\r\n"
                 "Content-Type: text/event-stream\r\n"
                 "Cache-Control: no-cache\r\n"
                 "Connection: keep-alive\r\n"
                 "%@"
                 "X-Accel-Buffering: no\r\n"
                 "\r\n"
                 "event: ready\n"
                 "data: {\"ok\":true}\n\n",
                 cors];
            NSData *hdrData = [headers dataUsingEncoding:NSUTF8StringEncoding];
            if (!hdrData || !egd_send_all(clientFD, hdrData.bytes, hdrData.length)) {
                close(clientFD);
                return;
            }
            // Nonblocking writes for SSE broadcasts prevent a stalled client from freezing the main run loop.
            fcntl(clientFD, F_SETFL, O_NONBLOCK);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (self.clients.count >= kMaxClients) {
                    close(clientFD);
                    return;
                }
                [self.clients addObject:@(clientFD)];
            });
            return;
        }

        if ([requestLine hasPrefix:@"GET /health "]) {
            egd_send_response(clientFD, @"200 OK", @"application/json; charset=utf-8", @"{\"ok\":true}\n", allowedOrigin);
        } else if ([requestLine hasPrefix:@"OPTIONS "]) {
            egd_send_response(clientFD, @"204 No Content", @"text/plain; charset=utf-8", @"", allowedOrigin);
        } else {
            egd_send_response(clientFD, @"404 Not Found", @"text/plain; charset=utf-8", @"Not found\n", allowedOrigin);
        }
        close(clientFD);
    });
}

- (void)broadcastJSON:(NSDictionary *)payload {
    if (self.clients.count == 0) return;
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:payload options:0 error:nil];
    if (!jsonData) return;
    NSString *json = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
    NSString *message = [NSString stringWithFormat:@"event: gesture\ndata: %@\n\n", json];
    NSData *frame = [message dataUsingEncoding:NSUTF8StringEncoding];

    NSMutableArray<NSNumber *> *dead = [NSMutableArray array];
    for (NSNumber *fdNum in self.clients) {
        int fd = fdNum.intValue;
        if (!egd_send_all(fd, frame.bytes, frame.length)) {
            [dead addObject:fdNum];
            close(fd);
        }
    }
    [self.clients removeObjectsInArray:dead];
}

- (void)sendKeepAlive {
    NSData *frame = [@":keepalive\n\n" dataUsingEncoding:NSUTF8StringEncoding];
    NSMutableArray<NSNumber *> *dead = [NSMutableArray array];
    for (NSNumber *fdNum in self.clients) {
        int fd = fdNum.intValue;
        if (!egd_send_all(fd, frame.bytes, frame.length)) {
            [dead addObject:fdNum];
            close(fd);
        }
    }
    [self.clients removeObjectsInArray:dead];
}

@end

@interface EGDGestureMonitor : NSObject
@property(nonatomic, strong) EGDGestureServer *server;
@property(nonatomic, assign) NSInteger sequence;
@property(nonatomic, assign) BOOL inGesture;
@property(nonatomic, strong) id globalMonitor;
@property(nonatomic, strong) id localMonitor;
- (instancetype)initWithServer:(EGDGestureServer *)server;
- (void)start;
@end

@implementation EGDGestureMonitor

- (instancetype)initWithServer:(EGDGestureServer *)server {
    self = [super init];
    if (self) {
        _server = server;
        _sequence = 0;
        _inGesture = NO;
    }
    return self;
}

- (void)start {
    __weak typeof(self) weakSelf = self;
    self.globalMonitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskScrollWheel handler:^(NSEvent *event) {
        [weakSelf handleEvent:event];
    }];
    self.localMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskScrollWheel handler:^NSEvent * _Nullable(NSEvent * _Nonnull event) {
        [weakSelf handleEvent:event];
        return event;
    }];
}

- (void)handleEvent:(NSEvent *)event {
    NSArray<NSString *> *phase = egd_phase_names(event.phase);
    NSArray<NSString *> *momentum = egd_phase_names(event.momentumPhase);
    BOOL shouldBegin = [phase containsObject:@"mayBegin"] || [phase containsObject:@"began"];
    BOOL shouldEnd = [phase containsObject:@"ended"] || [phase containsObject:@"cancelled"];
    int64_t tsMs = (int64_t)llround([[NSDate date] timeIntervalSince1970] * 1000.0);

    if (shouldBegin && !self.inGesture) {
        self.inGesture = YES;
        [self broadcastKind:@"gestureScrollBegin" event:event timestamp:tsMs phase:phase momentum:momentum];
    }

    if (self.inGesture) {
        [self broadcastKind:@"gestureScrollUpdate" event:event timestamp:tsMs phase:phase momentum:momentum];
    }

    if (shouldEnd && self.inGesture) {
        [self broadcastKind:@"gestureScrollEnd" event:event timestamp:tsMs phase:phase momentum:momentum];
        self.inGesture = NO;
    }
}

- (void)broadcastKind:(NSString *)kind
                event:(NSEvent *)event
            timestamp:(int64_t)tsMs
                phase:(NSArray<NSString *> *)phase
             momentum:(NSArray<NSString *> *)momentum {
    self.sequence += 1;
    NSDictionary *payload = @{
        @"kind": kind,
        @"seq": @(self.sequence),
        @"tsMs": @(tsMs),
        @"phase": phase,
        @"momentumPhase": momentum,
        @"deltaX": @(event.scrollingDeltaX),
        @"deltaY": @(event.scrollingDeltaY),
        @"hasPreciseScrollingDeltas": @(event.hasPreciseScrollingDeltas),
    };
    [self.server broadcastJSON:payload];
}

@end

int main(int argc, const char * argv[]) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];

        EGDGestureServer *server = [EGDGestureServer new];
        if (![server start]) {
            fprintf(stderr, "[egdesk-gesture-helper] failed to start server\n");
            return 1;
        }

        EGDGestureMonitor *monitor = [[EGDGestureMonitor alloc] initWithServer:server];
        [monitor start];
        [NSApp run];
    }
    return 0;
}
