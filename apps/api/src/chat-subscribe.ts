/**
 * Subscribe a channel's live chat to Clip Network's chat connector (docs/HIGHLIGHT_DISCOVERY_PLAN.md, D5).
 * Only message counts are kept; they become highlight signals for that channel's recordings.
 *
 *   node dist/chat-subscribe.js twitch <broadcaster user id>
 *     needs TWITCH_CLIENT_ID, TWITCH_APP_ACCESS_TOKEN, TWITCH_CHAT_BOT_USER_ID, TWITCH_EVENTSUB_SECRET (10-100
 *     characters) and PUBLIC_API_URL (HTTPS, port 443). The bot account must have authorized the app for
 *     user:read:chat and user:bot, and the broadcaster for channel:bot (not needed if the bot is a moderator).
 *   node dist/chat-subscribe.js kick [<broadcaster user id>]
 *     needs KICK_ACCESS_TOKEN (a user token with events:subscribe, or an app token plus the broadcaster id).
 *     Kick sends events to the webhook URL set for the app in Kick's developer settings:
 *     <PUBLIC_API_URL>/api/v1/integrations/kick/webhook
 */
import { subscribeKickChat, subscribeTwitchChat } from './services/chat-connectors.js';

const [platform, id] = process.argv.slice(2);
const need = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

async function main() {
  if (platform === 'twitch' && id) {
    const result = await subscribeTwitchChat({
      clientId: need('TWITCH_CLIENT_ID'), appAccessToken: need('TWITCH_APP_ACCESS_TOKEN'), botUserId: need('TWITCH_CHAT_BOT_USER_ID'),
      secret: need('TWITCH_EVENTSUB_SECRET'), broadcasterUserId: id,
      callbackUrl: `${need('PUBLIC_API_URL').replace(/\/$/, '')}/api/v1/integrations/twitch/eventsub`,
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  if (platform === 'kick') {
    const result = await subscribeKickChat({ accessToken: need('KICK_ACCESS_TOKEN'), ...(id ? { broadcasterUserId: Number(id) } : {}) });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  console.error('Usage: node dist/chat-subscribe.js twitch <broadcaster user id> | kick [<broadcaster user id>]');
  return 2;
}

main().then((code) => process.exit(code)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
