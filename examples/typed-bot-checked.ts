import type { BotApi } from '../src/index.js';

export async function sendWidget(
  api: BotApi,
  chat: bigint,
  signal: AbortSignal
) {
  const { supports_guest_queries } = await api.methods.getMe({}, { signal });
  const message = await api.methods.sendWidget(
    {
      chat_id: chat,
      html: '<p>hello</p>',
      allow_queries: supports_guest_queries,
    },
    { signal }
  );
  return message.widget;
}

export function checkArguments(api: BotApi) {
  // @ts-expect-error Widget html is required.
  void api.methods.sendWidget({ chat_id: 1 });
  // @ts-expect-error Unknown methods remain available through callApi.
  void api.methods.futureExtension();
}
