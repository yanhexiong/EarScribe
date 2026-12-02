import { useCopy } from '../i18n/context';
import { Check, LockKeyhole } from 'lucide-react';
import './material-workflow-navigation.css';

export type MaterialWorkflowStage = 'transcript' | 'cloze' | 'overview';
const steps: Array<{ id: MaterialWorkflowStage; title: string; description: string }> = [
  { id: 'transcript', title: '文稿准备与校对', description: '导入或生成文稿，校对文字和音频' },
  { id: 'cloze', title: '制作挖空练习', description: '人工选词或 AI 挖空，核对答案' },
  { id: 'overview', title: '总览与微调', description: '检查整体效果，定位到句子修改' },
];
export function MaterialWorkflowNavigation({
  stage,
  onNavigate,
  disabled = false,
  completed = [],
  locked = {},
}: {
  stage: MaterialWorkflowStage;
  onNavigate: (stage: MaterialWorkflowStage) => void;
  disabled?: boolean;
  completed?: MaterialWorkflowStage[];
  locked?: Partial<Record<MaterialWorkflowStage, string>>;
}) {
  const t = useCopy();
  return (
    <nav className="material-workflow-navigation" aria-label={t('材料制作步骤')}>
      {steps.map((step, index) => (
        <button
          type="button"
          key={step.id}
          className={
            'material-workflow-step' +
            (stage === step.id ? ' is-active' : '') +
            (locked[step.id] ? ' is-locked' : '')
          }
          aria-current={stage === step.id ? 'step' : undefined}
          disabled={disabled || Boolean(locked[step.id])}
          data-tooltip={locked[step.id] ? t(locked[step.id]!) : undefined}
          onClick={() => onNavigate(step.id)}
        >
          <span className="material-workflow-step__number">
            {locked[step.id] ? (
              <LockKeyhole size={14} />
            ) : completed.includes(step.id) && stage !== step.id ? (
              <Check size={16} />
            ) : (
              index + 1
            )}
          </span>
          <span className="material-workflow-step__copy">
            <strong>{t(step.title)}</strong>
            <small>{t(locked[step.id] || step.description)}</small>
          </span>
        </button>
      ))}
    </nav>
  );
}
