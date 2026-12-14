// 结构化日志：单行 JSON，Workers Logs 可按字段检索；不打印密钥/正文。
export type LogLevel = 'info' | 'warn' | 'error';

export function logEvent(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
    const line = JSON.stringify({ level, event, ts: new Date().toISOString(), ...fields });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
}

export function logError(event: string, error: unknown, fields: Record<string, unknown> = {}): void {
    const e = error instanceof Error ? error : new Error(String(error));
    logEvent('error', event, { ...fields, errorName: e.name, errorMessage: e.message.slice(0, 500) });
}
