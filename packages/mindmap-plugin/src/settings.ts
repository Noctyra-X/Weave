import { App, Notice, PluginSettingTab, Setting } from 'obsidian';
import {
  BackgroundGridStyle,
  EdgeCurveStyle,
  EdgeGlowSize,
  EmbedAspectRatio,
  LayoutDirection,
  ShatterBurstStyle,
} from './core/types';
import type WeaveMindMapPlugin from './main';

export class WeaveMindMapSettingTab extends PluginSettingTab {
  private plugin: WeaveMindMapPlugin;

  constructor(app: App, plugin: WeaveMindMapPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName('交互与特效').setHeading();

    new Setting(containerEl)
      .setName('启用粒子与切割特效')
      .setDesc('包含右键光刃斩痕、连线回弹、节点劈裂碎片、拖拽尾迹与创建光环脉冲。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableEffects).onChange(async (value) => {
          this.plugin.settings.enableEffects = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('启用交互合成音效')
      .setDesc('使用 Web Audio 实时合成清脆的连线、切断、脱落与创建反馈音效（无外部音频文件）。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableSound).onChange(async (value) => {
          this.plugin.settings.enableSound = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('右键空白划刀切断')
      .setDesc('在空白处按住右键拖动划过连线可断开分支，划过节点可直接劈裂删除。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableRightClickCut).onChange(async (value) => {
          this.plugin.settings.enableRightClickCut = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('拖拽快速抖动脱落')
      .setDesc('按住左键拖动子节点并快速左右抖动，自动甩断与父节点的连线并独立为自由分支。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableShakeDetach).onChange(async (value) => {
          this.plugin.settings.enableShakeDetach = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('边缘内发光宽度')
      .setDesc('控制刀划越界与撤销/重做时视口四边闪烁的宽度，默认按画布尺寸自适应。')
      .addDropdown((dd) =>
        dd
          .addOption('auto', '自动适配画布尺寸（克制）')
          .addOption('thin', '极细辉光')
          .addOption('medium', '适中')
          .addOption('wide', '醒目')
          .setValue(this.plugin.settings.edgeGlowSize || 'auto')
          .onChange(async (value) => {
            this.plugin.settings.edgeGlowSize = value as EdgeGlowSize;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('切碎节点爆点预设')
      .setDesc('右键光刃斩碎节点时的中心爆点视觉风格。')
      .addDropdown((dd) =>
        dd
          .addOption('cross', '十字斩击星芒（默认）')
          .addOption('ring', '断裂冲击波环')
          .addOption('diamond', '菱形能量脉冲')
          .addOption('fracture', '极简裂口闪光')
          .addOption('circle', '经典圆环能量波')
          .setValue(this.plugin.settings.shatterBurstStyle || 'cross')
          .onChange(async (value) => {
            this.plugin.settings.shatterBurstStyle = value as ShatterBurstStyle;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('切断连线爆点预设')
      .setDesc('右键划断或拖拽抖动甩断连线时的中心爆点视觉风格。')
      .addDropdown((dd) =>
        dd
          .addOption('cross', '十字斩击星芒（默认）')
          .addOption('ring', '断裂冲击波环')
          .addOption('diamond', '菱形能量脉冲')
          .addOption('fracture', '极简裂口闪光')
          .addOption('circle', '经典圆环能量波')
          .setValue(this.plugin.settings.edgeCutBurstStyle || 'cross')
          .onChange(async (value) => {
            this.plugin.settings.edgeCutBurstStyle = value as ShatterBurstStyle;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName('外观与默认排版').setHeading();

    new Setting(containerEl)
      .setName('默认导图保存目录')
      .setDesc('新建 .mindmap 文件的存放路径；留空时自动存到 Assets/MindMaps（不占用 Workbench）。')
      .addText((text) =>
        text
          .setPlaceholder('Assets/MindMaps')
          .setValue(this.plugin.settings.defaultFolder || '')
          .onChange(async (value) => {
            this.plugin.settings.defaultFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('默认流程图保存目录')
      .setDesc('新建 .flow 流程图文件的存放路径；留空时自动存到 Assets/Diagrams。')
      .addText((text) =>
        text
          .setPlaceholder('Assets/Diagrams')
          .setValue(this.plugin.settings.flowDefaultFolder || '')
          .onChange(async (value) => {
            this.plugin.settings.flowDefaultFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('笔记内嵌导图默认宽屏展示')
      .setDesc('关闭时严格与笔记正文同宽（默认）；开启后会在宽屏编辑器里居中拓宽。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.embedWideMode ?? false).onChange(async (value) => {
          this.plugin.settings.embedWideMode = value;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName('笔记内嵌导图比例')
      .setDesc('未拖拽自定义尺寸时按笔记宽度等比缩放。')
      .addDropdown((dd) =>
        dd
          .addOption('16/9', '16:9（默认）')
          .addOption('16/10', '16:10')
          .addOption('3/2', '3:2')
          .addOption('4/3', '4:3')
          .addOption('2/1', '2:1')
          .setValue(this.plugin.settings.embedAspectRatio || '16/9')
          .onChange(async (value) => {
            this.plugin.settings.embedAspectRatio = value as EmbedAspectRatio;
            this.plugin.settings.embedHeight = 0;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('内嵌卡片拖拽缩放步进')
      .setDesc('拖拽导图卡片右下角调整宽高时的像素步进（自动保存到代码块）。')
      .addDropdown((dd) =>
        dd
          .addOption('1', '1px（自由平滑）')
          .addOption('10', '10px')
          .addOption('25', '25px')
          .addOption('50', '50px（默认）')
          .addOption('100', '100px')
          .setValue(String(this.plugin.settings.embedResizeStep ?? 50))
          .onChange(async (value) => {
            this.plugin.settings.embedResizeStep = Math.max(1, Number(value) || 50);
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('兼容 mindmap 简写代码块')
      .setDesc('若装了 Markmap 等其他导图插件请关闭此项防冲突（关闭后重载生效）；推荐日常用 ```wmm 或 ```weave-mindmap。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.enableMindmapAlias ?? true).onChange(async (value) => {
          this.plugin.settings.enableMindmapAlias = value;
          await this.plugin.saveSettings();
          if (value) {
            this.plugin.ensureMindmapAliasIfEnabled();
          } else {
            new Notice('已关闭 ```mindmap 接管，重载 Obsidian 后生效');
          }
        }),
      );

    new Setting(containerEl)
      .setName('默认导图布局')
      .setDesc('新建 .mindmap 文件时采用的默认自动布局方向。')
      .addDropdown((dd) =>
        dd
          .addOption('both', '经典双向导图')
          .addOption('right', '向右逻辑图')
          .addOption('left', '向左逻辑图')
          .addOption('down', '向下组织架构图')
          .addOption('catalog', '目录组织图')
          .addOption('timeline-down', '横向时间轴（向下）')
          .addOption('timeline', '横向时间轴（交替）')
          .addOption('timeline-v-right', '纵向时间轴（向右）')
          .addOption('timeline-v', '纵向时间轴（交替）')
          .addOption('fishbone', '向右鱼骨图')
          .addOption('fishbone-left', '向左鱼骨图')
          .addOption('tree-table', '树形表格')
          .setValue(this.plugin.settings.defaultLayout)
          .onChange(async (value) => {
            this.plugin.settings.defaultLayout = value as LayoutDirection;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('连线风格')
      .setDesc('选择父子节点之间的连线曲线样式。')
      .addDropdown((dd) =>
        dd
          .addOption('bezier', '平滑贝塞尔曲线')
          .addOption('orthogonal', '规整直角折线')
          .addOption('straight', '极简直线')
          .setValue(this.plugin.settings.edgeStyle)
          .onChange(async (value) => {
            this.plugin.settings.edgeStyle = value as EdgeCurveStyle;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('画布背景纹理')
      .setDesc('自动跟随 Obsidian 当前明暗主题配色。')
      .addDropdown((dd) =>
        dd
          .addOption('dots', '细密点阵')
          .addOption('grid', '浅色网格')
          .addOption('none', '纯净空白')
          .setValue(this.plugin.settings.backgroundGrid)
          .onChange(async (value) => {
            this.plugin.settings.backgroundGrid = value as BackgroundGridStyle;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName('显示折叠计数徽章')
      .setDesc('节点有子节点时显示折叠按钮及隐藏节点计数（+N）。')
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoFoldIndicator).onChange(async (value) => {
          this.plugin.settings.autoFoldIndicator = value;
          await this.plugin.saveSettings();
        }),
      );
  }
}
