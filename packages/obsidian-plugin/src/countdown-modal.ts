import { App, Modal, setIcon } from 'obsidian';
import {
  DEFAULT_COUNTDOWN_CATEGORIES,
  advanceCountdownDate,
  isValidCountdownDate,
  localDate,
  type CountdownCycle,
  type CountdownInput,
  type CountdownItem,
} from './core';

export interface CountdownModalOptions {
  initial?: CountdownItem | null;
  onSubmit: (input: CountdownInput) => Promise<boolean>;
  onDelete?: (id: string) => Promise<void>;
}

export class CountdownEditModal extends Modal {
  private readonly opts: CountdownModalOptions;

  constructor(app: App, opts: CountdownModalOptions) {
    super(app);
    this.opts = opts;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('weave-new-note-modal');
    contentEl.addClass('weave-cd-modal');

    const initial = this.opts.initial ?? null;
    const isEdit = Boolean(initial);

    contentEl.createEl('h3', { text: isEdit ? '编辑到期倒计时' : '新建到期倒计时' });

    const form = contentEl.createDiv({ cls: 'weave-bm-form' });

    // 1. 名称
    const titleField = form.createDiv({ cls: 'weave-bm-field' });
    titleField.createEl('label', { text: '提醒名称', cls: 'weave-bm-label' });
    const titleInput = titleField.createEl('input', {
      type: 'text',
      cls: 'weave-bm-input',
      attr: { placeholder: '例如：B站大会员、ChatGPT Plus、域名续费…' },
    });
    titleInput.value = initial?.title ?? '';

    // 2. 到期日期 + 快捷推算按钮
    const dateField = form.createDiv({ cls: 'weave-bm-field' });
    const dateHead = dateField.createDiv({ cls: 'weave-cd-field-head' });
    dateHead.createEl('label', { text: '到期日期', cls: 'weave-bm-label' });

    const quickRow = dateHead.createDiv({ cls: 'weave-cd-quick-dates' });
    const datePillWrap = dateField.createDiv({ cls: 'weave-date-pill-wrap is-modal' });
    const dateInput = datePillWrap.createEl('input', {
      type: 'date',
      cls: 'weave-date-native-hidden',
      attr: { tabindex: '-1', 'aria-hidden': 'true' },
    });
    dateInput.value = initial?.date ?? advanceCountdownDate(localDate(), 'monthly');

    const dateBtn = datePillWrap.createEl('button', {
      type: 'button',
      cls: 'weave-modal-date-btn',
    });
    const dateIco = dateBtn.createSpan({ cls: 'weave-act-ico' });
    setIcon(dateIco, 'calendar');
    const dateText = dateBtn.createSpan({ text: dateInput.value || '选择到期日期' });

    const syncDate = () => {
      const val = dateInput.value.trim();
      dateText.setText(val || '选择到期日期');
      dateBtn.toggleClass('has-value', Boolean(val));
    };
    syncDate();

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

    const quickDefs: Array<{ label: string; cycle: CountdownCycle }> = [
      { label: '+1月', cycle: 'monthly' },
      { label: '+3月', cycle: 'quarterly' },
      { label: '+1年', cycle: 'yearly' },
    ];
    for (const q of quickDefs) {
      const qBtn = quickRow.createEl('button', {
        type: 'button',
        text: q.label,
        cls: 'weave-cd-quick-btn',
        attr: { title: `从今天起往后推 ${q.label}` },
      });
      qBtn.addEventListener('click', () => {
        dateInput.value = advanceCountdownDate(localDate(), q.cycle);
        syncDate();
      });
    }

    // 3. 分类标签
    const catField = form.createDiv({ cls: 'weave-bm-field' });
    catField.createEl('label', { text: '分类', cls: 'weave-bm-label' });
    const catPills = catField.createDiv({ cls: 'weave-bm-cat-pills' });
    let selectedCategory = initial?.category || '会员';
    const categories = Array.from(
      new Set<string>([...DEFAULT_COUNTDOWN_CATEGORIES, ...(selectedCategory ? [selectedCategory] : [])]),
    );
    const catBtns: Array<{ name: string; btn: HTMLButtonElement }> = [];
    const syncCatActive = () => {
      for (const item of catBtns) {
        item.btn.toggleClass('is-active', item.name === selectedCategory);
      }
    };
    for (const c of categories) {
      const btn = catPills.createEl('button', {
        type: 'button',
        text: c,
        cls: 'weave-chip',
      });
      btn.addEventListener('click', () => {
        selectedCategory = c;
        syncCatActive();
      });
      catBtns.push({ name: c, btn });
    }
    syncCatActive();

    // 4. 续期周期 + 提前提醒天数
    const optRow = form.createDiv({ cls: 'weave-modal-row' });

    const cycleWrap = optRow.createDiv({ cls: 'weave-modal-field' });
    cycleWrap.createEl('label', { text: '续期周期', cls: 'weave-modal-label' });
    const cycleSelect = cycleWrap.createEl('select', { cls: 'dropdown' });
    const cycleOptions: Array<{ value: CountdownCycle; text: string }> = [
      { value: 'none', text: '不重复（一次性）' },
      { value: 'monthly', text: '每月续期' },
      { value: 'quarterly', text: '每季续期' },
      { value: 'yearly', text: '每年续期' },
    ];
    for (const o of cycleOptions) {
      cycleSelect.createEl('option', { value: o.value, text: o.text });
    }
    cycleSelect.value = initial?.cycle ?? 'monthly';

    const warnWrap = optRow.createDiv({ cls: 'weave-modal-field' });
    warnWrap.createEl('label', { text: '临期提醒', cls: 'weave-modal-label' });
    const warnSelect = warnWrap.createEl('select', { cls: 'dropdown' });
    const warnOptions = [3, 7, 15, 30];
    const initWarn = initial?.warnDays ?? 7;
    if (!warnOptions.includes(initWarn)) warnOptions.push(initWarn);
    warnOptions.sort((a, b) => a - b);
    for (const days of warnOptions) {
      warnSelect.createEl('option', {
        value: String(days),
        text: days === 0 ? '仅当天提醒' : `提前 ${days} 天提醒`,
      });
    }
    warnSelect.value = String(initWarn);

    // 5. 备注
    const noteField = form.createDiv({ cls: 'weave-bm-field' });
    noteField.createEl('label', { text: '备注（可选）', cls: 'weave-bm-label' });
    const noteInput = noteField.createEl('input', {
      type: 'text',
      cls: 'weave-bm-input',
      attr: { placeholder: '例如：支付宝自动续费、198元/年、记得提前取消…' },
    });
    noteInput.value = initial?.note ?? '';

    // Footer
    const footer = contentEl.createDiv({ cls: 'weave-modal-footer weave-cd-modal-footer' });
    if (isEdit && initial && this.opts.onDelete) {
      const delBtn = footer.createEl('button', {
        type: 'button',
        text: '删除',
        cls: 'weave-cd-del-btn',
      });
      delBtn.addEventListener('click', () => {
        delBtn.disabled = true;
        void this.opts.onDelete?.(initial.id).finally(() => {
          this.close();
        });
      });
    } else {
      footer.createDiv({ cls: 'weave-cd-footer-spacer' });
    }

    const rightOps = footer.createDiv({ cls: 'weave-cd-footer-right' });
    const cancelBtn = rightOps.createEl('button', { text: '取消', type: 'button' });
    const submitBtn = rightOps.createEl('button', {
      text: isEdit ? '保存' : '添加',
      type: 'button',
      cls: 'mod-cta',
    });

    const submit = async () => {
      const title = titleInput.value.trim();
      if (!title) {
        titleInput.focus();
        return;
      }
      const date = dateInput.value.trim();
      if (!isValidCountdownDate(date)) {
        dateBtn.focus();
        return;
      }

      submitBtn.disabled = true;
      try {
        const parsedWarn = Number(warnSelect.value);
        const ok = await this.opts.onSubmit({
          ...(initial ? { id: initial.id } : {}),
          title,
          date,
          category: selectedCategory,
          cycle: cycleSelect.value as CountdownCycle,
          warnDays: Number.isFinite(parsedWarn) ? parsedWarn : 7,
          note: noteInput.value.trim(),
        });
        if (ok) this.close();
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
    noteInput.addEventListener('keydown', (evt) => {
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
