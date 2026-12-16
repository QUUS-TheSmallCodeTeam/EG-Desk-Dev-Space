import { guardBridgeRequest, readJsonBody, sendJson, setBridgeCors } from './codex-bridge-http.mjs';
import { normalizeGateAnswer } from './egdesk-task-graph.mjs';
import { nativeTaskError } from './egdesk-task-native-store.mjs';
import { looksSecret } from './egdesk-task-sources.mjs';

const SCOPE = ['graphId', 'requestId', 'runId', 'parentTaskId', 'requestedBy'];
const PUBLIC_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
function fields(value, allowed, required = allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !allowed.includes(key)) ||
      required.some((key) => !Object.hasOwn(value, key))) {
    throw nativeTaskError('TASK_HTTP_INPUT', 'Invalid task request fields', 400);
  }
}

// The verification receipts remain server-private. UI receives statuses and
// evidence references, never a receipt that can be offered as completion proof.
export function publicGraph(value) {
  if (!value) return null;
  return { ...value, tasks: value.tasks.map((task) => {
    const { receipt, approvalReceipt, attempts, lateOutcomes, ...rest } = task;
    return { ...rest, evidenceRefs: receipt?.evidenceRefs ?? [],
      approvalStatus: approvalReceipt?.outcome ?? null,
      attempts: attempts.map(({ attemptId, status }) => ({ attemptId, status })),
      lateOutcomeCount: lateOutcomes.length };
  }) };
}

/**
 * Mount as await handler(req,res,url); false means another handler owns the URL.
 * GET /tasks/state?graphId=ID
 * POST /tasks/submit {boardId,graph} (queues only)
 * POST /tasks/activate|cancel|resume {boardId,scope}
 * POST /tasks/cancel also accepts closeBoard:true; poll board.canClose or await
 * adapter.waitForBoardStop before removing that Board's UI.
 * POST /tasks/retry {boardId,scope,taskId,operationId}
 * POST /tasks/approval {boardId,scope,taskId,approvalId,decision:'approved'|'rejected'}
 * POST /tasks/continue {boardId,scope,taskId,gateId,answer?} manual fallback for one
 * waiting or expired external gate (userAction, oauth, file, terminalExit); needs continueGate.
 *   A question gate (userAction with response, CHAT-06) needs answer
 *   { choice: optionId } or { text } (1-500 characters, or the gate's maxLength):
 *   400 TASK_GATE_ANSWER for a missing, wrong or extra answer, 400
 *   TASK_GATE_ANSWER_PRIVATE for text that looks like a password, key or
 *   personal number (nothing is kept). continueGate then gets
 *   { graphId, taskId, gateId, boardId, answer } — without an answer, as before,
 *   { graphId, taskId, gateId }.
 * No client execution settings, raw prompt, native approval or receipt endpoint.
 */
// hintsOfGraph(graphId) (L1 c26): the room a plan's graph belongs to, so its account is the one checked; undefined = the default sign-in, as before.
export function createTaskHttpHandler({ graph, adapter, ensureAuth, checkOpen, port = 39218, continueGate = null, hintsOfGraph = () => undefined, assertGraphApproved = () => {} }) {
  if (typeof ensureAuth !== 'function') throw new TypeError('ensureAuth is required');
  function state(graphId) {
    const native = adapter.getState(graphId);
    if (!native) throw nativeTaskError('TASK_NOT_FOUND', 'No registered task graph', 404);
    return { graph: publicGraph(graph.getGraph(graphId)), native,
      board: adapter.boardState(graph, { boardId: native.boardId, requestedBy: native.scope.requestedBy }) };
  }
  return async (req, res) => {
    let url;
    try { url = new URL(req.url, `http://127.0.0.1:${port}`); }
    catch { return false; }
    if (!url.pathname.startsWith('/tasks/')) return false;
    if (!guardBridgeRequest(req, port)) {
      sendJson(res, 403, { code: 'TASK_LOOPBACK_REQUIRED', error: 'Untrusted task request origin' });
      return true;
    }
    setBridgeCors(req, res);
    try {
      if (url.pathname === '/tasks/state') {
        if (req.method !== 'GET') {
          if (!res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader?.('Allow', 'GET');
          sendJson(res, 405, { code: 'TASK_METHOD_NOT_ALLOWED', error: 'Use GET' });
          return true;
        }
        const graphIds = url.searchParams.getAll('graphId');
        if ([...url.searchParams.keys()].some((key) => key !== 'graphId') || graphIds.length !== 1 || !graphIds[0]) {
          throw nativeTaskError('TASK_HTTP_INPUT', 'graphId is required', 400);
        }
        await ensureAuth(hintsOfGraph(graphIds[0]));
        checkOpen?.();
        sendJson(res, 200, state(graphIds[0]));
        return true;
      }
      const action = url.pathname.slice('/tasks/'.length);
      const postActions = ['submit', 'activate', 'cancel', 'retry', 'resume', 'approval',
        ...(typeof continueGate === 'function' ? ['continue'] : [])];
      if (!postActions.includes(action)) {
        sendJson(res, 404, { code: 'TASK_ROUTE_NOT_FOUND', error: 'Unknown task endpoint' });
        return true;
      }
      if (req.method !== 'POST') {
        if (!res.destroyed && !res.writableEnded && !res.headersSent) res.setHeader?.('Allow', 'POST');
        sendJson(res, 405, { code: 'TASK_METHOD_NOT_ALLOWED', error: 'Use POST' });
        return true;
      }
      if (url.search) {
        throw nativeTaskError('TASK_HTTP_INPUT', 'Unexpected query fields', 400);
      }
      const body = await readJsonBody(req);
      if (action === 'submit') {
        fields(body, ['boardId', 'graph']);
        if (typeof body.boardId !== 'string' || !body.boardId.length || body.boardId.length > 2048 || /[\u0000-\u001f\u007f]/.test(body.boardId) || !body.boardId.isWellFormed()) {
          throw nativeTaskError('TASK_HTTP_INPUT', 'Invalid boardId', 400);
        }
        await ensureAuth();
        checkOpen?.();
        const submitted = await graph.submitGraph(body.graph);
        await adapter.registerGraph({ boardId: body.boardId, graph: submitted });
        sendJson(res, 201, state(submitted.graphId));
        return true;
      }
      const extras = { activate: [], cancel: ['closeBoard'], retry: ['taskId', 'operationId'],
        resume: [], approval: ['taskId', 'approvalId', 'decision'], continue: ['taskId', 'gateId', 'answer'] }[action];
      const required = action === 'cancel' ? [] : action === 'continue' ? ['taskId', 'gateId'] : extras;
      fields(body, ['boardId', 'scope', ...extras], ['boardId', 'scope', ...required]);
      fields(body.scope, SCOPE);
      // Cancel has no auth wait. Once admitted, finish the fence, journal and response together.
      if (action === 'cancel') checkOpen?.();
      adapter.assertScope(body.scope, body.boardId);
      if (action !== 'cancel') {
        await ensureAuth(hintsOfGraph(body.scope.graphId));
        checkOpen?.();
        adapter.assertScope(body.scope, body.boardId);
        assertGraphApproved(body.scope.graphId);
      }
      if (action === 'cancel') {
        if (body.closeBoard !== undefined && typeof body.closeBoard !== 'boolean') {
          throw nativeTaskError('TASK_HTTP_INPUT', 'closeBoard must be boolean', 400);
        }
        if (body.closeBoard === true) {
          await adapter.cancelBoard(graph, { boardId: body.boardId, requestedBy: body.scope.requestedBy });
        } else {
          await adapter.fenceGraph(body.scope, body.boardId);
          adapter.assertScope(body.scope, body.boardId);
          await graph.cancelGraph(body.scope);
        }
      } else if (action === 'resume') {
        await adapter.reconcile(graph, body.scope);
        adapter.assertScope(body.scope, body.boardId);
        if (!graph.getGraph(body.scope.graphId).cancelRequested) await graph.resumeGraph(body.scope);
      } else if (action === 'continue') {
        if (adapter.getState(body.scope.graphId).fenced) throw nativeTaskError('TASK_FENCED', 'Graph is cancelled');
        const waiting = () => graph.getGraph(body.scope.graphId)?.tasks.find((item) => item.taskId === body.taskId)
          ?.gates?.find((gate) => gate.gateId === body.gateId && ['waiting', 'expired'].includes(gate.status) &&
            !['task', 'approval'].includes(gate.kind));
        const gate = waiting();
        if (!gate) throw nativeTaskError('TASK_GATE_STALE', 'Gate is not waiting');
        let answer;
        try {
          answer = normalizeGateAnswer(gate, body.answer);
        } catch (cause) {
          throw nativeTaskError('TASK_GATE_ANSWER', cause.code === 'E_TASK_ANSWER' ? cause.message : 'Invalid answer', 400);
        }
        if (answer?.text !== undefined && looksSecret(answer.text)) {
          throw nativeTaskError('TASK_GATE_ANSWER_PRIVATE', 'The answer looks like a password, key or personal number', 400);
        }
        await continueGate({ graphId: body.scope.graphId, taskId: body.taskId, gateId: body.gateId,
          ...(answer === undefined ? {} : { boardId: body.boardId, answer }) });
        adapter.assertScope(body.scope, body.boardId);
        if (waiting()) throw nativeTaskError('TASK_GATE_STALE', 'Gate could not be continued');
      } else if (action === 'approval') {
        const task = graph.getGraph(body.scope.graphId)?.tasks.find((item) => item.taskId === body.taskId);
        if (task?.status !== 'approval-required') throw nativeTaskError('TASK_APPROVAL_STALE', 'Task is not awaiting preapproval');
        await graph.approveTask(await adapter.decideTaskApproval(body));
      } else {
        if (adapter.getState(body.scope.graphId).fenced) throw nativeTaskError('TASK_FENCED', 'Graph is cancelled');
        if (action === 'activate') await graph.activateGraph(body.scope);
        else await graph.retryTask({ ...body.scope, taskId: body.taskId, operationId: body.operationId });
      }
      sendJson(res, action === 'cancel' ? 202 : 200, state(body.scope.graphId));
    } catch (error) {
      const code = typeof error?.code === 'string' && PUBLIC_ERROR_CODE.test(error.code) ? error.code : null;
      const graphStatus = code === 'E_TASK_INPUT' ? 400 :
        ['E_TASK_SCOPE', 'E_TASK_STATE', 'E_TASK_IDEMPOTENCY', 'E_TASK_RECONCILE', 'E_TASK_RECEIPT'].includes(code) ? 409 : 500;
      sendJson(res, Number.isInteger(error?.httpStatus) && error.httpStatus >= 400 && error.httpStatus <= 599 ?
        error.httpStatus : graphStatus, { code: code ?? 'TASK_ERROR',
        error: 'Task request could not be completed' });
    }
    return true;
  };
}
