import type { ServerAuthUser } from "./session";

export interface DbError {
  message: string;
  code?: string;
  details?: string;
  hint?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface QueryResult<T = any> {
  data: T;
  error: DbError | null;
  count?: number | null;
}

export type AppUser = ServerAuthUser;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface RealtimePayload<T = any> {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: T;
  old: Partial<T>;
}

export interface RealtimeChannelLike {
  on: (
    event: string,
    filter: {
      event?: string;
      schema?: string;
      table?: string;
      filter?: string;
    },
    callback: (payload: RealtimePayload) => void,
  ) => RealtimeChannelLike;
  subscribe: (cb?: (status: string) => void) => RealtimeChannelLike;
  unsubscribe?: () => void;
}
