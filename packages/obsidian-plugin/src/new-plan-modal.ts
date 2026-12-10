import { App, Modal, setIcon } from 'obsidian';
import type { PlanHorizon } from './core';

export interface NewPlanInput {
  title: string;
  horizon: PlanHorizon;
  targetDate: string;
  goal: string;
  milestones: string[];
}

export class NewPlanModal extends Modal {
  private readonly onSubmit: (input: NewPlanInput) => Promise<void>;

  constructor(app: App, onSubmit: (input: NewPlanInput) => Promise<void>) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('weave-new-note-modal');

    contentEl.createEl('h3', { text: '新建长期规划' });

    const titleInput = contentEl.createEl('input', {
      type: 'text',
      cls: 'weave-modal-input',
      attr: { placeholder: '规划名称，例如「2026 摄影用光进阶」…' },
    });

    const row = contentEl.createDiv({ cls: 'weave-modal-row' });

    const horizonWrap = row.createDiv({ cls: 'weave-modal-field' });
    horizonWrap.createEl('label', { text: '规划周期', cls: 'weave-modal-label' });
    const horizonSelect = horizonWrap.createEl('select', { cls: 'dropdown' });
    horizonSelect.createEl('option', { value: 'quarter', text: '季度目标' });
    horizonSelect.createEl('option', { value: 'year', text: '年度目标' });
    horizonSelect.createEl('option', { value: 'long', text: '长期愿景' });

    const dateWrap = row.createDiv({ cls: 'weave-modal-field' });
    dateWrap.createEl('label', { text: '目标日期（可选）', cls: 'weave-modal-label' });
    const datePillWrap = dateWrap.createDiv({ cls: 'weave-date-pill-wrap is-modal' });
    const dateInput = datePillWrap.createEl('input', {
      type: 'date',
      cls: 'weave-date-native-hidden',
      attr: { tabindex: '-1', 'aria-hidden': 'true' },
    });
    const dateBtn = datePillWrap.createEl('button', {
      type: 'button',
      cls: 'weave-modal-date-btn',
    });
    const dateIco = dateBtn.createSpan({ cls: 'weave-act-ico' });
    setIcon(dateIco, 'calendar');
    const dateText = dateBtn.createSpan({ text: '选择目标日期' });

    const clearDateBtn = datePillWrap.createEl('button', {
      type: 'button',
      cls: 'weave-date-clear-btn',
      attr: { title: '清除日期', 'aria-label': '清除日期' },
    });
    setIcon(clearDateBtn, 'x');
    clearDateBtn.style.display = 'none';

    const syncDate = () => {
      const val = dateInput.value.trim();
      dateText.setText(val || '选择目标日期');
      dateBtn.toggleClass('has-value', Boolean(val));
      clearDateBtn.style.display = val ? '' : 'none';
    };
    dateBtn.addEventListener('click', () => {
      const pickerInput = dateInput as HTMLInputElement & { showPicker?: () => void };
      if (typeof pickerInput.showPicker === 'function') {
        try {
          pickerInput.showPicker();
          return;
        } catch {
          // fallback below
        }
      }
      dateInput.focus();
      dateInput.click();
    });
    dateInput.addEventListener('change', syncDate);
    clearDateBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      dateInput.value = '';
      syncDate();
    });

    const goalWrap = contentEl.createDiv({ cls: 'weave-modal-field weave-modal-block' });
    goalWrap.createEl('label', { text: '核心目标（可选）', cls: 'weave-modal-label' });
    const goalInput = goalWrap.createEl('input', {
      type: 'text',
      cls: 'weave-modal-text',
      attr: { placeholder: '一句话说明做到什么算达成…' },
    });

    const msWrap = contentEl.createDiv({ cls: 'weave-modal-field weave-modal-block' });
    msWrap.createEl('label', { text: '初始里程碑（可选，每行一条，也可建好后在主页直接添加）', cls: 'weave-modal-label' });
    const msInput = msWrap.createEl('textarea', {
      cls: 'weave-modal-textarea',
      attr: { rows: '3', placeholder: '掌握户外曝光双补偿\n完成 5 组人像实拍' },
    });

    const footer = contentEl.createDiv({ cls: 'weave-modal-footer' });
    const cancelBtn = footer.createEl('button', { text: '取消', type: 'button' });
    const submitBtn = footer.createEl('button', { text: '创建', type: 'button', cls: 'mod-cta' });

    const submit = async () => {
      const title = titleInput.value.trim();
      if (!title) {
        titleInput.focus();
        return;
      }
      const milestones = msInput.value
        .split(/\r?\n/)
        .map((s) => s.replace(/^[-*]\s*(?:\[[ xX]\]\s*)?/, '').trim())
        .filter(Boolean);

      submitBtn.disabled = true;
      try {
        await this.onSubmit({
          title,
          horizon: horizonSelect.value as PlanHorizon,
          targetDate: dateInput.value.trim(),
          goal: goalInput.value.trim(),
          milestones,
        });
        this.close();
      } finally {
        submitBtn.disabled = false;
      }
    };

    cancelBtn.addEventListener('click', () => this.close());
    submitBtn.addEventListener('click', () => void submit());
    titleInput.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' && !evt.isComposing) {
        evt.preventDefault();
        void submit();
      }
    });

    window.setTimeout(() => titleInput.focus(), 10);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
