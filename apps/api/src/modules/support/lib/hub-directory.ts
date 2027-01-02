import { type UserRole } from "@clinic/shared";

export interface HubClient {
  readonly id: string;
  readonly name: string;
  readonly entryUrl: string;
}

export interface HubUser {
  readonly id: string;
  readonly name: string;
  readonly role: UserRole;
}
