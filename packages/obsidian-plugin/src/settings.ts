import { App, PluginSettingTab, Setting } from 'obsidian';
import {
  NOTE_STYLE_PRESETS,
  type CategoryRule,
  type HomeWidgetsConfig,
  type NoteStyleId,
  type SharedConfig,
} from './core';
import type WeavePlugin from './main';

type SettingsTabId = 'general' | 'categories' | 'advanced';

export class WeaveSettingTab extends PluginSettingTab {
  private readonly plugin: WeavePlugin;
  private activeTab: SettingsTabId = 'general';
  private renderVersion = 0;

  constructor(app: App, plugin: WeavePlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const version = ++this.renderVersion;
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass('weave-settings');

    // 顶部极简配置状态栏（遵循 Obsidian 插件规范，不在设置页顶部重复 h2 插件名）
    const header = containerEl.createDiv({ cls: 'weave-settings-header' });
    const titleWrap = header.createDiv();
    titleWrap.createDiv({ text: '共享配置与工作台设置', cls: 'weave-settings-title' });
    titleWrap.createEl('div', {
      text: this.plugin.hasConfigNote()
        ? `共享配置自动写入 ${this.plugin.settings.configNotePath}`
        : `未找到 ${this.plugin.settings.configNotePath}（使用兜底默认值）`,
      cls: 'weave-settings-sub',
    });

    if (this.plugin.hasConfigNote()) {
      const openBtn = header.createEl('button', {
        text: '打开 Config.md',
        type: 'button',
        cls: 'weave-ghost-btn',
      });
      openBtn.addEventListener('click', () => void this.plugin.openConfigNote());
    }

    // 3 个分段标签页
    const nav = containerEl.createDiv({ cls: 'weave-tabs' });
    const tabs: Array<{ id: SettingsTabId; label: string }> = [
      { id: 'general', label: '常规' },
      { id: 'categories', label: '分类指导' },
      { id: 'advanced', label: 'AI 与路径' },
    ];
    for (const t of tabs) {
      const btn = nav.createEl('button', {
        text: t.label,
        type: 'button',
        cls: `weave-tab${this.activeTab === t.id ? ' is-active' : ''}`,
      });
      btn.addEventListener('click', () => {
        if (this.activeTab === t.id) return;
        this.activeTab = t.id;
        this.display();
      });
    }

    const panel = containerEl.createDiv({ cls: 'weave-tab-panel' });
    void this.plugin.loadSharedConfig().then((cfg) => {
      if (version !== this.renderVersion) return;
      if (this.activeTab === 'general') this.renderGeneralTab(panel, cfg);
      else if (this.activeTab === 'categories') this.renderCategoriesTab(panel, cfg);
      else this.renderAdvancedTab(panel, cfg);
    });
  }

  private renderGeneralTab(el: HTMLElement, cfg: SharedConfig): void {
    const styleSetting = new Setting(el)
      .setName('AI 笔记排版风格')
      .setDesc(NOTE_STYLE_PRESETS.find((p) => p.id === cfg.note_style)?.desc || '');
    styleSetting.addDropdown((dd) => {
      for (const preset of NOTE_STYLE_PRESETS) {
        dd.addOption(preset.id, preset.label);
      }
      dd.setValue(cfg.note_style).onChange(async (value) => {
        const next = value as NoteStyleId;
        const found = NOTE_STYLE_PRESETS.find((p) => p.id === next);
        if (found) styleSetting.setDesc(found.desc);
        await this.plugin.updateSharedConfig('note_style', next);
      });
    });

    new Setting(el)
      .setName('开始学习时自动移入 Workbench')
      .setDesc('在 Inbox 点击「开始学习」后立即移入 Workbench')
      .addToggle((toggle) =>
        toggle.setValue(cfg.auto_move_to_workbench).onChange(async (value) => {
          this.plugin.settings.autoMoveToWorkbench = value;
          await this.plugin.updateSharedConfig('auto_move_to_workbench', value);
          await this.plugin.saveSettings();
        }),
      );

    new Setting(el)
      .setName('图片附件分桶方式')
      .setDesc('RSS 与视频截帧图片的存放规则')
      .addDropdown((dd) =>
        dd
          .addOption('month', '按年月（YYYY-MM/）')
          .addOption('flat', '直接平铺')
          .setValue(cfg.attachment_bucket)
          .onChange(async (value) => {
            await this.plugin.updateSharedConfig('attachment_bucket', value);
          }),
      );

    new Setting(el)
      .setName('入库时同步写日记 AI 日志')
      .setDesc('关闭时只记录到 Assets/System/Logs/')
      .addToggle((toggle) =>
        toggle.setValue(cfg.daily_ai_log).onChange(async (value) => {
          await this.plugin.updateSharedConfig('daily_ai_log', value);
        }),
      );

    new Setting(el).setName('界面显示（仅当前设备）').setHeading();

    new Setting(el)
      .setName('笔记左下角悬浮操作条')
      .setDesc('仅在 Inbox 和 Workbench 笔记左下角显示极简操作胶囊')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showBanner).onChange(async (value) => {
          this.plugin.settings.showBanner = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(el).setName('主页总览显示模块').setHeading();

    const widgetDefs: Array<{ key: keyof HomeWidgetsConfig; name: string }> = [
      { key: 'clockCalendar', name: '时钟与日历' },
      { key: 'heatmap', name: '活跃热力图' },
      { key: 'countdowns', name: '到期倒计时' },
      { key: 'tasks', name: '待办清单' },
      { key: 'plans', name: '长期规划' },
      { key: 'memo', name: '随手便签' },
      { key: 'bookmarks', name: '网址收藏' },
      { key: 'workbench', name: '正在学习' },
      { key: 'inbox', name: '待决定收集箱' },
      { key: 'commands', name: 'AI 快捷指令' },
      { key: 'categories', name: '知识库分类' },
      { key: 'recent', name: '最近动态' },
    ];

    for (const def of widgetDefs) {
      new Setting(el).setName(def.name).addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.homeWidgets[def.key]).onChange(async (value) => {
          this.plugin.settings.homeWidgets[def.key] = value;
          await this.plugin.saveSettings();
        }),
      );
    }
  }

  private renderCategoriesTab(el: HTMLElement, cfg: SharedConfig): void {
    el.createEl('p', {
      text: '入库时按从上到下的顺序匹配最核心的 1 个文件夹；单篇笔记也可手写 category 属性指定。',
      cls: 'weave-muted-note',
    });

    const rules: CategoryRule[] = cfg.category_rules.map((r) => ({ ...r }));
    let dirty = false;

    const table = el.createDiv({ cls: 'weave-cat-table' });
    const head = table.createDiv({ cls: 'weave-cat-row weave-cat-head' });
    head.createSpan({ text: '#', cls: 'weave-cat-col-idx' });
    head.createSpan({ text: '文件夹', cls: 'weave-cat-col-name' });
    head.createSpan({ text: '归档指导', cls: 'weave-cat-col-desc' });
    head.createSpan({ text: '', cls: 'weave-cat-col-ops' });

    const bodyEl = table.createDiv({ cls: 'weave-cat-body' });

    const footer = el.createDiv({ cls: 'weave-rules-footer' });
    const addBtn = footer.createEl('button', { text: '+ 添加分类', type: 'button' });
    const saveBtn = footer.createEl('button', { text: '保存', type: 'button', cls: 'mod-cta' });
    saveBtn.disabled = true;

    const markDirty = () => {
      dirty = true;
      saveBtn.disabled = false;
    };

    const renderRows = () => {
      bodyEl.empty();
      rules.forEach((item, idx) => {
        const row = bodyEl.createDiv({ cls: 'weave-cat-row' });

        row.createSpan({ text: String(idx + 1), cls: 'weave-cat-col-idx' });

        const nameInput = row.createEl('input', {
          type: 'text',
          cls: 'weave-cat-col-name weave-inline-input',
          value: item.category,
          attr: { placeholder: '分类名' },
        });
        nameInput.addEventListener('input', () => {
          item.category = nameInput.value;
          markDirty();
        });

        const descInput = row.createEl('input', {
          type: 'text',
          cls: 'weave-cat-col-desc weave-inline-input',
          value: item.guidance,
          attr: { placeholder: '什么笔记放这里、边界如何区分…' },
        });
        descInput.title = item.guidance;
        descInput.addEventListener('input', () => {
          item.guidance = descInput.value;
          descInput.title = descInput.value;
          markDirty();
        });

        const ops = row.createDiv({ cls: 'weave-cat-col-ops' });
        const up = ops.createEl('button', { text: '↑', type: 'button', cls: 'weave-icon-btn', attr: { title: '上移' } });
        up.disabled = idx === 0;
        up.addEventListener('click', () => {
          if (idx === 0) return;
          [rules[idx - 1], rules[idx]] = [rules[idx], rules[idx - 1]];
          markDirty();
          renderRows();
        });

        const down = ops.createEl('button', { text: '↓', type: 'button', cls: 'weave-icon-btn', attr: { title: '下移' } });
        down.disabled = idx === rules.length - 1;
        down.addEventListener('click', () => {
          if (idx === rules.length - 1) return;
          [rules[idx + 1], rules[idx]] = [rules[idx], rules[idx + 1]];
          markDirty();
          renderRows();
        });

        const del = ops.createEl('button', {
          text: '×',
          type: 'button',
          cls: 'weave-icon-btn weave-icon-del',
          attr: { title: '删除规则（不删文件夹和笔记）' },
        });
        del.disabled = rules.length <= 1;
        del.addEventListener('click', () => {
          if (rules.length <= 1) return;
          rules.splice(idx, 1);
          markDirty();
          renderRows();
        });
      });
    };

    renderRows();

    addBtn.addEventListener('click', () => {
      rules.push({ category: '', guidance: '' });
      markDirty();
      renderRows();
      const inputs = bodyEl.querySelectorAll<HTMLInputElement>('.weave-cat-col-name');
      inputs[inputs.length - 1]?.focus();
    });

    saveBtn.addEventListener('click', () => {
      if (!dirty) return;
      saveBtn.disabled = true;
      void this.plugin.saveCategoryRules(rules).then(() => {
        dirty = false;
        this.display();
      });
    });
  }

  private renderAdvancedTab(el: HTMLElement, cfg: SharedConfig): void {
    new Setting(el).setName('视频总结').setHeading();

    new Setting(el)
      .setName('自动截取高清配图')
      .setDesc('摄影、PPT、教程类视频默认截关键帧入正文')
      .addToggle((toggle) =>
        toggle.setValue(cfg.video_auto_screenshots).onChange(async (value) => {
          await this.plugin.updateSharedConfig('video_auto_screenshots', value);
        }),
      );

    this.addNumberSetting(el, {
      name: '单篇最多配图张数',
      value: cfg.video_max_screenshots,
      min: 1,
      max: 16,
      key: 'video_max_screenshots',
    });

    new Setting(el).setName('RSS 筛选').setHeading();

    this.addNumberSetting(el, {
      name: '默认回看天数',
      value: cfg.rss_days,
      min: 1,
      max: 60,
      key: 'rss_days',
    });

    this.addNumberSetting(el, {
      name: '单次最多收入篇数',
      value: cfg.rss_max_select,
      min: 1,
      max: 20,
      key: 'rss_max_select',
    });

    new Setting(el).setName('入库规范').setHeading();

    this.addNumberSetting(el, {
      name: '一句话摘要字数上限',
      value: cfg.summary_max_chars,
      min: 20,
      max: 200,
      key: 'summary_max_chars',
    });

    this.addNumberSetting(el, {
      name: 'related 相关笔记上限',
      value: cfg.related_max,
      min: 1,
      max: 15,
      key: 'related_max',
    });

    const details = el.createEl('details', { cls: 'weave-advanced-details' });
    details.createEl('summary', { text: '目录路径（一般无需改动）' });

    const pathFields: Array<{ name: string; key: keyof SharedConfig; placeholder: string }> = [
      { name: '主页', key: 'home_path', placeholder: 'Home/Home.md' },
      { name: '收集箱', key: 'inbox_folder', placeholder: 'Assets/Inbox' },
      { name: 'Workbench', key: 'workbench_folder', placeholder: 'Workbench' },
      { name: 'Notes', key: 'notes_folder', placeholder: 'Notes' },
      { name: '规划目录', key: 'plans_folder', placeholder: 'Assets/Plans' },
      { name: '待办文件', key: 'tasks_file', placeholder: 'Assets/Plans/Tasks.md' },
      { name: '随手便签', key: 'memo_file', placeholder: 'Assets/Plans/Memo.md' },
      { name: '网址收藏', key: 'bookmarks_file', placeholder: 'Assets/Plans/Bookmarks.md' },
      { name: '到期倒计时', key: 'countdowns_file', placeholder: 'Assets/Plans/Countdowns.md' },
      { name: '附件根目录', key: 'attachments_folder', placeholder: 'Assets/Attachments' },
      { name: '原档 Clips', key: 'clips_folder', placeholder: 'Assets/Clips' },
      { name: 'PDF 目录', key: 'pdf_folder', placeholder: 'Assets/Attachments/PDF' },
      { name: '模板目录', key: 'templates_folder', placeholder: 'Assets/System/Templates' },
      { name: 'AI 日志', key: 'logs_folder', placeholder: 'Assets/System/Logs' },
      { name: '合并归档', key: 'merged_folder', placeholder: 'Assets/System/Merged' },
    ];

    for (const f of pathFields) {
      new Setting(details).setName(f.name).addText((text) => {
        text.setPlaceholder(f.placeholder).setValue(String(cfg[f.key] ?? ''));
        text.inputEl.addEventListener('blur', () => {
          const val = text.getValue().trim() || f.placeholder;
          void this.plugin.updateSharedConfig(f.key, val);
        });
      });
    }
  }

  private addNumberSetting(
    containerEl: HTMLElement,
    opts: { name: string; desc?: string; value: number; min: number; max: number; key: string },
  ): void {
    const s = new Setting(containerEl).setName(opts.name);
    if (opts.desc) s.setDesc(opts.desc);
    s.addText((text) => {
      text.inputEl.type = 'number';
      text.inputEl.min = String(opts.min);
      text.inputEl.max = String(opts.max);
      text.inputEl.style.width = '76px';
      text.setValue(String(opts.value));
      text.inputEl.addEventListener('change', () => {
        const n = Math.max(opts.min, Math.min(opts.max, Math.floor(Number(text.getValue()) || opts.value)));
        text.setValue(String(n));
        void this.plugin.updateSharedConfig(opts.key, n);
      });
    });
  }
}
