namespace NodeJS {
  interface ProcessEnv {
    FONT_AWESOME_ACCOUNT_ID: string
    SLACK_TOKEN_WORK: string
    SLACK_TOKEN_HOME?: string
    SERVER_POLLING_SECONDS?: string
    SLACK_POLLING_ACTIVE_SECONDS?: string
    SLACK_POLLING_INACTIVE_SECONDS?: string
    SLACK_POLLING_START_TIME?: string
    SLACK_POLLING_END_TIME?: string
    SLACK_POLLING_TIMEZONE?: string
    SLACK_STATUS_RECONCILIATION_SECONDS?: string
    SLACK_SIGNING_SECRET?: string
    SLACK_USER_ID?: string
    OUT_OF_OFFICE_STATUS_REGEX?: string
    OUT_OF_OFFICE_MIN_HOURS?: number
    TURN_MONITOR_ON_URL?: string
    HOME_ASSISTANT_BASE_URL?: string
    HOME_ASSISTANT_TOKEN?: string
    TEAMS_CALLBACK_SECRET?: string
    TEAMS_HEARTBEAT_TIMEOUT_SECONDS?: number
    LOG_LEVEL?: string
  };

}

declare namespace Express {
  interface Request {
    rawBody?: Buffer;
  }
}