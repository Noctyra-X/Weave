import { App, Modal } from 'obsidian';

export class NewNoteModal extends Modal {
  private readonly onSubmit: (title: string) => Promise<void>;

  constructor(app: App, onSubmit: (title: string) => Promise<void>) {
    super(app);
    this.onSubmit = onSubmit;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('weave-new-note-modal');

    contentEl.createEl('h3', { text: '新建手写笔记（Workbench）' });

    const input = contentEl.createEl('input', {
      type: 'text',
      cls: 'weave-modal-input',
      attr: { placeholder: '输入笔记标题，按回车创建…' },
    });

    const footer = contentEl.createDiv({ cls: 'weave-modal-footer' });
    const cancelBtn = footer.createEl('button', { text: '取消' });
    const submitBtn = footer.createEl('button', { text: '创建并打开', cls: 'mod-cta' });

    const submit = async () => {
      const value = input.value.trim();
      if (!value) {
        input.focus();
        return;
      }
      submitBtn.disabled = true;
      try {
        await this.onSubmit(value);
        this.close();
      } finally {
        submitBtn.disabled = false;
      }
    };

    cancelBtn.addEventListener('click', () => this.close());
    submitBtn.addEventListener('click', () => void submit());
    input.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' && !evt.isComposing) {
        evt.preventDefault();
        void submit();
      }
    });

    window.setTimeout(() => input.focus(), 10);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
