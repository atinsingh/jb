import { AccessToken } from 'livekit-server-sdk';

export const conciergeRoomName = (bookingId: string) =>
  `concierge-${bookingId}`;

export async function conciergeCallToken(input: {
  apiKey: string;
  apiSecret: string;
  room: string;
  identity: string;
  name?: string;
  expiresAt: Date;
  now?: Date;
}): Promise<string> {
  const now = input.now ?? new Date();
  const ttl = Math.max(
    60,
    Math.ceil((input.expiresAt.getTime() - now.getTime()) / 1000),
  );
  const token = new AccessToken(input.apiKey, input.apiSecret, {
    identity: input.identity,
    name: input.name,
    ttl,
  });
  token.addGrant({
    roomJoin: true,
    room: input.room,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
  });
  return token.toJwt();
}
