// Each invocation reconstructs the bounded tool conversation from the same
// workbook snapshot and the replies already received in this execution.
// Only a missing response causes a new HTTP Request node to run.
function castleAssistantStep(body, responses = [], model) {
  let cursor = 0;
  let progress = '';
  let pending;

  function castleAiProgress(_body, label) {
    progress = label;
  }

  function nextResponse(payload) {
    if (cursor === responses.length) {
      pending = { aiRequest: payload, progress };
      return null;
    }
    const data = responses[cursor++];
    const valid = data && !data.error && Array.isArray(data.output) &&
      (!data.status || data.status === 'completed' || data.status === 'incomplete');
    return {
      getResponseCode: () => valid ? 200 : 502,
      getContentText: () => JSON.stringify(data)
    };
  }

  /* CASTLE_AI_RULES */

  try {
    const assistant = castleAiRun(body);
    return pending || { reply: { ok: true, assistant } };
  } catch (error) {
    // Provider errors and JSON parser diagnostics can contain private input.
    const message = error.name === 'Error' ? error.message : 'The assistant could not process the response. Try a narrower request.';
    return { reply: { ok: false, error: { code: 'ASSISTANT_ERROR', message } } };
  }
}
