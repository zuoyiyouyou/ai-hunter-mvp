"use client";

// 候选人列表批量操作 Modal
//   - BatchOwnerModal: 批量改拥有者
//   - BatchTagsModal: 批量加/替换标签
// 状态仍由父组件 CandidatesFilter 持有, 本文件只做展示 + 回调

import { Button, Field, Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface OwnerOption {
  id: string;
  name: string;
  role: string;
}

export function BatchOwnerModal(props: {
  open: boolean;
  selectedCount: number;
  ownerOptions: OwnerOption[];
  ownerLoading: boolean;
  onClose: () => void;
  onApply: (newOwnerId: string) => void;
}) {
  const { open, selectedCount, ownerOptions, ownerLoading, onClose, onApply } = props;
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-label="批量改拥有者"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="pg-modal"
    >
      <div role="document" className="pg-modal__panel">
        <div className="pg-modal__hd">
          <h3 className="pg-modal__title">批量改拥有者</h3>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={16} />
          </Button>
        </div>
        <div className="pg-modal__bd">
          <p className="pg-sub">
            将选中的 <b className="pg-strong">{selectedCount}</b> 位候选人的拥有者改为下方选中的用户
          </p>
          {ownerLoading ? (
            <p className="pg-muted">加载用户列表中...</p>
          ) : ownerOptions.length === 0 ? (
            <div className="pg-notice pg-notice--danger">
              <Icon name="x-circle" size={14} />
              <span>暂无可选用户, 请先在管理后台添加用户</span>
            </div>
          ) : (
            <Field label="新拥有者">
              <select
                id="batch-owner-select"
                className="ds-field__control"
                defaultValue=""
                onChange={(e) => {
                  const newOwnerId = e.target.value;
                  if (newOwnerId) {
                    onApply(newOwnerId);
                    e.target.value = "";
                  }
                }}
              >
                <option value="" disabled>-- 选择新拥有者 (共 {ownerOptions.length} 人) --</option>
                {ownerOptions.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({labelOf(ROLE_LABEL, u.role)})
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <div className="pg-modal__ft">
          <Button variant="default" size="sm" onClick={() => onClose()}>
            取消
          </Button>
        </div>
      </div>
    </div>
  );
}

export function BatchTagsModal(props: {
  open: boolean;
  selectedCount: number;
  tagInput: string;
  setTagInput: (v: string) => void;
  tagInputList: string[];
  addTagToList: () => void;
  removeTagFromList: (tag: string) => void;
  batchLoading: boolean;
  onClose: () => void;
  onApply: (mode: "add" | "replace") => void;
}) {
  const { open, selectedCount, tagInput, setTagInput, tagInputList, addTagToList, removeTagFromList, batchLoading, onClose, onApply } = props;
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-label="批量打标签"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="pg-modal"
    >
      <div role="document" className="pg-modal__panel">
        <div className="pg-modal__hd">
          <h3 className="pg-modal__title">批量打标签</h3>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={16} />
          </Button>
        </div>
        <div className="pg-modal__bd">
          <p className="pg-sub">
            给选中的 <b className="pg-strong">{selectedCount}</b> 位候选人加/替换标签
          </p>
          <Field label="新增标签" hint="输入后按 Enter 或点 + (≤ 20 字符)">
            <div className="pg-row">
              <input
                id="batch-tag-input"
                className="ds-field__control pg-grow"
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addTagToList();
                  }
                }}
                placeholder="输入标签"
                maxLength={20}
              />
              <Button
                variant="default"
                size="sm"
                onClick={addTagToList}
                disabled={!tagInput.trim()}
                aria-label="添加标签"
              >
                +
              </Button>
            </div>
          </Field>
          {/* 已加的标签列表 */}
          {tagInputList.length > 0 && (
            <div className="pg-map__tags">
              {tagInputList.map((t) => (
                <Tag key={t} tone="accent" size="sm">
                  {t}
                  <button
                    onClick={() => removeTagFromList(t)}
                    className="pg-tag__x"
                    title="移除标签"
                    aria-label={`移除标签 ${t}`}
                  >
                    <Icon name="close" size={10} />
                  </button>
                </Tag>
              ))}
            </div>
          )}
        </div>
        <div className="pg-modal__ft pg-modal__ft--between">
          <span className="pg-muted">{tagInputList.length} / 50 个标签</span>
          <div className="pg-row">
            <Button
              variant="default"
              size="sm"
              onClick={() => onClose()}
              disabled={batchLoading}
            >
              取消
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={() => onApply("replace")}
              disabled={batchLoading || tagInputList.length === 0}
              title="替换为下方标签 (原有标签全部清空)"
            >
              替换为
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => onApply("add")}
              disabled={batchLoading || tagInputList.length === 0}
              title="给候选人追加这些标签 (保留原有标签)"
            >
              添加
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
