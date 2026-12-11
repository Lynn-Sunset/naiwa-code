import assert from 'node:assert/strict';
import test from 'node:test';
import { answerQuestions, approval, plain } from '../src/terminal.mjs';

test('only an explicit yes grants one operation', async () => {
  for (const [reply, expected] of [[null, 'rejected'], ['', 'rejected'], ['n', 'rejected'], ['Y', 'allowed-once']]) {
    const result = await approval({ ask: async () => reply }, 'approval/request', { toolName: 'test' });
    assert.equal(result.outcome, expected);
  }
});

test('question choices preserve labels and multi-select answers', async () => {
  const replies = ['3', '1,2', '自定义'];
  const terminal = { ask: async () => replies.shift() };
  const questions = [
    { id: 'files', question: '哪些文件？', options: [{ label: '前端' }, { label: '后端' }], multiSelect: true },
    { id: 'note', question: '备注？' },
  ];
  const result = await answerQuestions(terminal, { questions }, { signal: new AbortController().signal });
  assert.deepEqual(result.answers, [
    { id: 'files', selected: ['前端', '后端'] }, { id: 'note', selected: [], custom: '自定义' },
  ]);
});

test('terminal text preserves ordinary lines and strips control sequences', () => {
  assert.equal(plain('\x1b[2Jfolder\r\nfile\x07'), 'folder\nfile');
});
