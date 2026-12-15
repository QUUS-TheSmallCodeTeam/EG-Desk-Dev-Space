// Lane P6c: Browser Card parent-process JSWindowActor for recording-synchronized timeline events.
// Temporary module/actor name (임시 이름).
//
// Parent resolves cardId from chrome-registered browsingContext ownership (never trusts
// content-claimed cardId) and routes events only while a timeline controller is active.

const activeControllers = new Set();

export function registerTimelineParentController(controller) {
  if (controller) activeControllers.add(controller);
  return () => { activeControllers.delete(controller); };
}

const BaseJSWindowActorParent = globalThis.JSWindowActorParent || class {};

export class EGDeskRecordingTimelineParent extends BaseJSWindowActorParent {
  #resolveCardContext() {
    try {
      const context = this.browsingContext || this.manager?.browsingContext;
      const bcId = context?.id ?? null;
      const topBcId = context?.top?.id ?? bcId;
      const browser = context?.top?.embedderElement || context?.embedderElement || null;
      const card = browser?.closest?.('.egd-browser-card') || null;
      const cardId = typeof card?.id === 'string' && card.id ? card.id : null;
      const ownerWindow = card?.ownerGlobal || browser?.ownerGlobal || null;
      return { context, bcId, topBcId, browser, card, cardId, ownerWindow };
    } catch {
      return null;
    }
  }

  receiveMessage(message) {
    if (!activeControllers.size || !message || typeof message !== 'object') return null;
    const info = this.#resolveCardContext();
    if (!info?.cardId) return null;

    const targets = [...activeControllers];
    if (message.name === 'EGDeskRecordingTimeline:ChildReady') {
      for (const controller of targets) {
        if (info.ownerWindow && controller.window && controller.window !== info.ownerWindow) continue;
        try {
          controller.onChildActorReady?.(this, info);
        } catch {}
      }
      return null;
    }

    if (message.name === 'EGDeskRecordingTimeline:Event') {
      const payload = message.data && typeof message.data === 'object' ? message.data : null;
      if (!payload) return null;
      for (const controller of targets) {
        if (info.ownerWindow && controller.window && controller.window !== info.ownerWindow) continue;
        try {
          controller.onBrowserActorEvent?.(info, payload);
        } catch {}
      }
      return null;
    }

    return null;
  }
}
