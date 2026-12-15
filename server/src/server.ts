import cors from '@elysiajs/cors';
import { serverTiming } from '@elysiajs/server-timing';
import { Elysia } from 'elysia';
import { CommentService } from './services/comments';
import { FaviconService } from "./services/favicon";
import { FeedService } from './services/feed';
import { FileService } from './services/files';
import { FriendService } from './services/friends';
import { RSSService } from './services/rss';
import { SEOService } from './services/seo';
import { StorageService } from './services/storage';
import { TagService } from './services/tag';
import { UserService } from './services/user';
import { ConfigService } from './services/config';
import { StatsService } from './services/stats';
import { AiService } from './services/ai';
import { logError } from './utils/log';

export const app = () => new Elysia({ aot: false })
    .use(cors({
        aot: false,
        // 仅自有域名 + 本地开发，保留 credentials 时禁止 *
        // 注意：@elysiajs/cors 1.0.2 的字符串 origin 比较有 bug（剥协议后与完整 origin 比较永不相等），必须用 RegExp
        origin: [
            /^https:\/\/blog\.115694\.xyz$/,
            /^https:\/\/gblog\.115694\.xyz$/,
            /^https:\/\/vercel\.blog\.115694\.xyz$/,
            /^https:\/\/fastly\.blog\.115694\.xyz$/,
            /^https:\/\/one\.blog\.115694\.xyz$/,
            /^https:\/\/rin-blog-f0y\.pages\.dev$/,
            /^https:\/\/115694\.xyz$/,
            /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
        ],
        methods: '*',
        allowedHeaders: [
            'authorization',
            'content-type',
            'x-thumbnail-parent'
        ],
        maxAge: 600,
        credentials: true,
        preflight: true
    }))
    .use(serverTiming({
        enabled: true,
    }))
    .use(UserService())
    .use(FaviconService())
    .use(FeedService())
    .use(CommentService())
    .use(TagService())
    .use(StorageService())
    .use(FileService())
    .use(FriendService())
    .use(SEOService())
    .use(RSSService())
    .use(ConfigService())
    .use(StatsService())
    .use(AiService())
    .get('/', () => `Hi`)
    .onError(({ path, params, code, error, set }) => {
        if (code === 'NOT_FOUND')
            return `${path} ${JSON.stringify(params)} not found`
        if (code === 'VALIDATION') {
            set.status = 422;
            return { error: 'Validation failed', message: error instanceof Error ? error.message.slice(0, 300) : undefined };
        }
        logError('api.unhandled', error, { path, code: String(code) });
        set.status = 500;
        return { error: 'Internal Server Error' };
    })

export type App = ReturnType<typeof app>;
