/**
 * The ways a message can reach someone. One notification fans out into one delivery per
 * channel, and `unique (notification_id, channel)` in the database (M2 step 4) guarantees a
 * notification never gets two email deliveries.
 *
 * Same plain-object-plus-union shape as DeliveryStatus, for the same reasons: the values are
 * the strings the database stores, and no extra runtime code is generated.
 */
export const Channel = {
  EMAIL: 'email',
  SMS: 'sms',
  PUSH: 'push',
  IN_APP: 'in_app',
} as const;

export type Channel = (typeof Channel)[keyof typeof Channel];
