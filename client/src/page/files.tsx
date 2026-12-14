import React, { useContext, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { FileManager } from '../components/file_manager/FileManager';
// @ts-ignore - 忽略类型错误
import { PageContainer } from '../components/container';
// @ts-ignore - 忽略类型错误
import { useDocumentTitle } from '../utils/documentTitle';
import { CapacityInfoInline } from '../components/CapacityInfo';
import { ProfileContext } from '../state/profile';
import UnauthorizedAccess from '../components/UnauthorizedAccess';
import { MacOSLoadingSpinner } from '../components/loading';

/**
 * 文件管理页面
 */
export function FilesPage() {
  const { t } = useTranslation();
  const profile = useContext(ProfileContext);

  // 使用函数默认值方式
  const pageTitle = t('files.page_title');
  useDocumentTitle(pageTitle, '- Rin Blog');

  // 权限检查：检查是否有token，如果有token但profile为空，说明还在加载中
  const hasToken = useMemo(() => document.cookie.includes('token='), []);

  // 如果有token但profile还没加载，显示加载状态
  if (hasToken && !profile) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <MacOSLoadingSpinner />
          <p className="text-ink-2 mt-4">{t('loading', { defaultValue: '加载中...' })}</p>
        </div>
      </div>
    );
  }

  // 权限检查：只有管理员可以访问文件管理页面
  if (!profile || !profile.permission) {
    return (
      <UnauthorizedAccess
        title={t('files.unauthorized.title', { defaultValue: '文件管理权限受限' })}
        description={t('files.unauthorized.description', {
          defaultValue: '文件管理功能仅限管理员使用。请使用管理员账户登录后再试。'
        })}
        showLoginButton={!profile} // 只有未登录时显示登录按钮
      />
    );
  }

  return (
    <PageContainer>
      {/* 页头层级：标题 > 说明（弱）> 用量（右上角次级信息，窄屏落到标题下方整行）
          去掉装饰性渐变线与标题下划线动画，改用一条 token 分隔线收口 */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 sm:gap-4 pt-2 pb-3 mb-3 border-b border-line-subtle/60">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-ink leading-tight">{pageTitle}</h1>
          <p className="text-sm text-ink-3 mt-1">{t('files.page_description')}</p>
        </div>
        <div className="shrink-0 text-sm text-ink-3">
          <CapacityInfoInline />
        </div>
      </div>

      <div className="w-full">
        {/* 管理页是浏览/管理语义（点文件预览），不是选择器；批量操作经工具栏进入选择模式 */}
        <FileManager showSelector={false} />
      </div>


    </PageContainer>
  );
} 