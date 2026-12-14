/**
 * 错误对象转可渲染字符串，禁止直接渲染 Error 对象（会整页崩溃）。
 * 全站唯一实现：字符串直用，Error / 带 message 的对象取 message，其余返回 ''，
 * 由调用方用 `errorToMessage(error) || t('error.network', ...)` 兜底文案。
 */
export function errorToMessage(error: unknown): string {
    if (!error) return '';
    if (typeof error === 'string') return error;
    if (error instanceof Error) return error.message;
    if (typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
        return (error as { message: string }).message;
    }
    return '';
}
