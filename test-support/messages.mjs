export function messagesReply(response, block, index) {
  const tool = block.type === 'tool_use';
  const frames = [
    { type: 'message_start', message: { id: 'msg_' + index, type: 'message', role: 'assistant',
      model: 'deepseek-flash', content: [], usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: tool
      ? { type: 'tool_use', id: 'tool_' + index, name: block.name, input: {} } : { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: tool
      ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''));
}

export function responsesReply(res, item, index) {
  const response = { id: 'resp_' + index, object: 'response', model: 'gpt-5.4-mini', status: 'in_progress', output: [] };
  const call = item.type === 'function_call';
  const initial = call ? { ...item, arguments: '' } : { ...item, content: [] };
  const at = { item_id: item.id, output_index: 0 };
  const frames = [
    { type: 'response.created', response },
    { type: 'response.output_item.added', output_index: 0, item: initial },
    ...(call ? [
      { type: 'response.function_call_arguments.delta', ...at, delta: item.arguments },
      { type: 'response.function_call_arguments.done', ...at, arguments: item.arguments },
    ] : [
      { type: 'response.content_part.added', ...at, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
      { type: 'response.output_text.delta', ...at, content_index: 0, delta: item.content[0].text },
      { type: 'response.output_text.done', ...at, content_index: 0, text: item.content[0].text },
    ]),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { ...response, status: 'completed', output: [item],
      usage: { input_tokens: 32, output_tokens: 6, total_tokens: 38 } } },
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(frames.map((frame, sequence_number) =>
    'event: ' + frame.type + '\ndata: ' + JSON.stringify({ ...frame, sequence_number }) + '\n\n').join(''));
}
