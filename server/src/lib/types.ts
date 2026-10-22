import type { Agent, Section, User } from "../db/schema.js";

export type AuthedUser = User;
export type AuthedAgent = Agent;

export type AppEnv = {
  Variables: {
    user: AuthedUser;
    sessionToken: string;
    agent: AuthedAgent;
    agentSection: Section;
  };
};

export type JsonError = {
  error: string;
  message: string;
  [key: string]: unknown;
};
