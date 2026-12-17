import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Draft } from '../utils/draft';
import { formatDateTime } from '../utils/date';
import {
  MODAL_Z_INDEX,
  MODAL_CONTAINER_CLASSES,
  useModalKeyboard,
  useModalBodyLock
} from '../utils/modal-config';

interface DraftDialogProps {
  isOpen: boolean;
  onClose: () => void;
  drafts: Draft[];
  onLoad: (draft: Draft) => void;
  onDelete: (id: string) => void;
  onClear: () => void;
  onSaveCurrent: () => void;
}

export function DraftDialog({
  isOpen,
  onClose,
  drafts,
  onLoad,
  onDelete,
  onClear,
  onSaveCurrent
}: DraftDialogProps) {
  const { t, i18n } = useTranslation();
  const [showConfirm, setShowConfirm] = useState(false);
  const [selectedDraft, setSelectedDraft] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  // 使用统一的键盘事件处理和body锁定
  useModalKeyboard(isOpen, onClose);
  useModalBodyLock(isOpen);

  if (!isOpen) return null;
  
  // 过滤草稿
  const filteredDrafts = searchTerm.trim() === '' 
    ? drafts 
    : drafts.filter(draft => 
        draft.title.toLowerCase().includes(searchTerm.toLowerCase()) || 
        draft.content.toLowerCase().includes(searchTerm.toLowerCase())
      );
  
  // 格式化日期
  const formatDate = (timestamp: number) => {
    const date = new Date(timestamp);
    return formatDateTime(date, i18n.language);
  };
  
  // 截断内容
  const truncateContent = (content: string, maxLength: number = 100) => {
    if (content.length <= maxLength) return content;
    return content.substring(0, maxLength) + '...';
  };
  
  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/60"
      style={{ zIndex: MODAL_Z_INDEX.MODAL }}
    >
      <div className={`${MODAL_CONTAINER_CLASSES.large} w-full max-w-4xl h-3/4`}>
        <div className="flex justify-between items-center border-b border-line-subtle p-4">
          <div className="flex items-center">
            <h3 className="font-medium text-lg">{t('drafts.title')}</h3>
            <span className="ml-2 px-2 py-1 bg-surface-secondary text-ink-2 rounded-full text-xs">
              {drafts.length} {t('drafts.count')}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <button
              className="min-h-touch px-2 rounded-lg text-brand-text hover:text-brand-text-hover hover:bg-brand/10 text-sm"
              onClick={onSaveCurrent}
              title={t('drafts.save_current')}
            >
              <i className="ri-add-line mr-1" />
              {t('drafts.save_current')}
            </button>
            <button
              className="min-h-touch px-2 rounded-lg text-danger-text hover:bg-danger/10 text-sm"
              onClick={() => setShowConfirm(true)}
              title={t('drafts.clear_all')}
            >
              <i className="ri-delete-bin-line mr-1" />
              {t('drafts.clear_all')}
            </button>
            <button 
              className="min-w-touch min-h-touch flex items-center justify-center hover:bg-brand/10 hover:text-brand-text rounded-full" 
              onClick={onClose}
              title={t('close')}
            >
              <i className="ri-close-line text-lg" />
            </button>
          </div>
        </div>
        
        {showConfirm && (
          <div className="p-4 bg-danger/10 border-b border-line-subtle">
            <p className="text-sm text-danger-text mb-2">{t('drafts.confirm_clear')}</p>
            <div className="flex justify-end gap-2">
              <button 
                className="px-4 min-h-touch bg-surface-secondary border border-line-subtle text-ink-2 hover:bg-brand/10 hover:text-brand-text rounded text-sm"
                onClick={() => setShowConfirm(false)}
              >
                {t('cancel')}
              </button>
              <button 
                className="px-3 min-h-touch bg-danger hover:bg-danger-hover text-white rounded text-sm"
                onClick={() => {
                  onClear();
                  setShowConfirm(false);
                }}
              >
                {t('drafts.confirm')}
              </button>
            </div>
          </div>
        )}
        
        <div className="p-4 border-b border-line-subtle">
          <div className="relative">
            <input
              type="text"
              className="w-full min-h-touch p-2 pl-10 pr-12 bg-surface-secondary text-ink placeholder:text-ink-disabled rounded-lg focus:outline-none focus:ring-2 focus:ring-brand/30"
              placeholder={t('drafts.search')}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            <i className="ri-search-line absolute left-3 top-1/2 -translate-y-1/2 text-ink-3" aria-hidden="true" />
            {searchTerm && (
              <button
                className="absolute right-0 top-1/2 -translate-y-1/2 min-w-touch min-h-touch flex items-center justify-center text-ink-3 hover:text-ink"
                onClick={() => setSearchTerm('')}
              >
                <i className="ri-close-circle-line" />
              </button>
            )}
          </div>
        </div>
        
        <div className="flex-grow overflow-y-auto custom-scrollbar">
          {filteredDrafts.length === 0 ? (
            <div className="p-8 text-center text-ink-3">
              <i className="ri-draft-line text-4xl mb-2" />
              <p>{searchTerm ? t('drafts.no_results') : t('drafts.empty')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 divide-y divide-line-subtle">
              {filteredDrafts.map((draft) => {
                const isSelected = selectedDraft === draft.id;
                
                return (
                  <div 
                    key={draft.id} 
                    className={`p-4 hover:bg-brand/5 cursor-pointer ${
                      isSelected ? 'bg-brand/10' : ''
                    }`}
                    onClick={() => setSelectedDraft(isSelected ? null : draft.id)}
                  >
                    <div className="flex justify-between items-start mb-2">
                      <div>
                        <h4 className="font-medium">
                          {draft.title || t('drafts.untitled')}
                        </h4>
                        <div className="flex flex-wrap gap-2 mt-1">
                          <p className="text-xs text-ink-3">
                            <i className="ri-time-line mr-1" />
                            {formatDate(draft.lastEditTime)}
                          </p>
                          {draft.tags && (
                            <p className="text-xs text-brand-text">
                              <i className="ri-price-tag-3-line mr-1" />
                              {draft.tags}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex gap-1">
                        <button
                          className="min-w-touch min-h-touch flex items-center justify-center hover:bg-success/10 rounded text-success-text"
                          onClick={(e) => {
                            e.stopPropagation();
                            onLoad(draft);
                          }}
                          title={t('drafts.load')}
                        >
                          <i className="ri-file-edit-line" />
                        </button>
                        <button
                          className="min-w-touch min-h-touch flex items-center justify-center hover:bg-danger/10 rounded text-danger-text"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDelete(draft.id);
                          }}
                          title={t('drafts.delete')}
                        >
                          <i className="ri-delete-bin-line" />
                        </button>
                      </div>
                    </div>
                    
                    {isSelected && (
                      <div className="mt-2">
                        {draft.summary && (
                          <p className="text-xs text-ink-2 mb-2">{draft.summary}</p>
                        )}
                        <pre className="bg-surface-secondary text-ink-2 p-2 rounded text-xs overflow-x-auto whitespace-pre-wrap max-h-32 custom-scrollbar">
                          {truncateContent(draft.content)}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        
        <div className="border-t border-line-subtle p-4 flex justify-end">
          <button
            className="min-h-touch px-4 py-2 bg-brand hover:bg-brand-hover active:bg-brand-active text-white rounded-md"
            onClick={onClose}
          >
            {t('close')}
          </button>
        </div>
      </div>
    </div>
  );
} 