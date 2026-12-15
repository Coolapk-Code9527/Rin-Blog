import { drizzle } from 'drizzle-orm/d1';

export interface Env {
    DB: D1Database;
    RIN_GITHUB_CLIENT_ID: string;
    RIN_GITHUB_CLIENT_SECRET: string;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    JWT_SECRET: string;
    FRONTEND_URL: string;
    S3_REGION: string,
    S3_ENDPOINT: string,
    S3_ACCESS_KEY_ID: string,
    S3_SECRET_ACCESS_KEY: string,
    S3_ACCESS_HOST: string,
    S3_BUCKET: string,
    S3_FOLDER: string,
    S3_CACHE_FOLDER: string,
    WEBHOOK_URL: string,
    S3_FORCE_PATH_STYLE: string,

    RSS_TITLE: string,
    RSS_DESCRIPTION: string,
    AVATAR: string,
    // AI（第0+1期，可选绑定，未绑时 AI 功能友好报错不影响博客）
    AI?: { run: (model: string, input: unknown) => Promise<any> },
    AI_QUEUE?: { send: (message: unknown) => Promise<void> },
    AI_ENCRYPTION_KEY?: string,
}

export function db(env: Env) {
    return drizzle(env.DB);
}
export default db;