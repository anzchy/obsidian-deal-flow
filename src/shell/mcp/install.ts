/**
 * 本地 MCP 的安装:三条命令(开启、关闭、状态与配置),以及插件卸载时的清理。
 * 默认关闭;只在用户于 Obsidian 里运行「开启本地 MCP」并在弹窗里确认后才开启,只对当前这个库生效。
 * 不持久化开启状态:重启 Obsidian 或重新加载插件后回到关闭。
 */
import { Modal, Notice, type App, type Plugin } from 'obsidian';
import { dialogActions, dialogHead, styleModal, ALERT_ATTR } from '../dialog';
import { McpBridge, type ProposalHost } from './bridge';
import { defaultMailboxRoot, Mailbox, realVaultPath } from './mailbox';
import { ProposalManager } from './proposals';
import { modalConfirmUi } from './ConfirmModal';
import { PROJECT_PLANNERS } from './project-writes';
import { REPORT_PLANNERS } from './report-writes';
import { PROPOSAL_TOOLS } from '../../core/mcp/proposal-tools';
import { localToday } from '../actions';

/** 插件默认的写入提议:Obsidian 弹窗确认,写入走插件已有的动作。 */
export function defaultProposals(app: App, today: () => string = () => localToday()): ProposalHost {
  return new ProposalManager({
    app, ui: modalConfirmUi(app), planners: { ...PROJECT_PLANNERS, ...REPORT_PLANNERS }, tools: PROPOSAL_TOOLS,
    today, notify: m => new Notice(m, 8000),
  });
}

export interface LocalMcpOptions {
  /** 信箱根目录(测试注入临时目录) */ root?: string;
  /** 库的绝对路径(测试注入;默认取 Obsidian 的库目录) */ vaultPath?: string;
  /** 轮询间隔;0 = 不起定时器 */ intervalMs?: number;
  /** 写入提议(默认 defaultProposals;测试可替换) */ proposals?: (app: App) => ProposalHost;
  /** 今天的日期(测试注入;默认本地日期) */ today?: () => string;
}

export interface LocalMcp {
  readonly bridge: McpBridge | null;
  enable(allow: { query: boolean; propose: boolean }): void;
  disable(reason?: string): boolean;
  vaultPath(): string | null;
}

const controllers = new WeakMap<object, LocalMcp>();
/** 测试与外壳用:取已安装的控制器。 */
export function localMcpOf(plugin: object): LocalMcp | undefined { return controllers.get(plugin); }

export const MCP_PRIVACY = '提醒:MCP 客户端(Claude Code、Codex 等)会把查询结果交给它所用的模型,可能离开本机。只开放你愿意让客户端读到的能力;不需要时请关闭。';

export function installLocalMcp(plugin: Plugin, opts: LocalMcpOptions = {}): LocalMcp {
  const app = plugin.app;
  const proposals = opts.proposals ?? ((a: App) => defaultProposals(a, opts.today));
  let bridge: McpBridge | null = null;
  const vaultPath = (): string | null => {
    if (opts.vaultPath) return opts.vaultPath;
    const base = (app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
    return base ? realVaultPath(base) : null;
  };
  const ctl: LocalMcp = {
    get bridge() { return bridge; },
    vaultPath,
    enable(allow) {
      const path = vaultPath();
      if (!path) throw new Error('取不到这个库在磁盘上的位置,本地 MCP 只支持桌面版的本地库。');
      bridge?.stop('本地 MCP 已在 Obsidian 里重新开启');
      const next = new McpBridge({
        app, mailbox: new Mailbox(opts.root ?? defaultMailboxRoot(), path), vaultName: app.vault.getName?.() ?? '',
        allow, proposals: proposals(app), ...(opts.today ? { today: opts.today } : {}),
      });
      next.start(opts.intervalMs ?? 300);
      bridge = next;
    },
    disable(reason) {
      if (!bridge) return false;
      bridge.stop(reason);
      bridge = null;
      return true;
    },
  };
  controllers.set(plugin, ctl);
  // 插件卸载或被禁用时:停止轮询、作废未决提议、删掉会话说明(测试替身没有 register,这里按需调用)
  (plugin as unknown as { register?: (cb: () => void) => void }).register?.(() => { ctl.disable('Deal Flow 插件已卸载'); });

  plugin.addCommand({
    id: 'mcp-enable', name: '开启本地 MCP(Claude Code、Codex)',
    callback: () => {
      const path = vaultPath();
      if (!path) { new Notice('取不到这个库在磁盘上的位置,本地 MCP 只支持桌面版的本地库。', 10000); return; }
      new EnableModal(app, path, true, allow => {
        ctl.enable(allow);
        new Notice(allow.propose ? '本地 MCP 已开启:可查询,可提出写入(每一项都要你在 Obsidian 里确认)。' : '本地 MCP 已开启:只开放查询。', 8000);
      }).open();
    },
  });
  plugin.addCommand({
    id: 'mcp-disable', name: '关闭本地 MCP',
    callback: () => { new Notice(ctl.disable() ? '本地 MCP 已关闭;未确认的写入提议已作废。' : '本地 MCP 本来就是关闭的。'); },
  });
  plugin.addCommand({
    id: 'mcp-status', name: '本地 MCP 状态与配置',
    callback: () => { new StatusModal(app, ctl).open(); },
  });
  return ctl;
}

/** 启动 stdio 进程的命令行(`--vault` 指向当前库)。服务端程序的位置由用户自己构建后填写。 */
export function serverCommand(vaultPath: string): string {
  return `node <仓库目录>/mcp/dist/deal-flow-mcp.cjs --vault ${JSON.stringify(vaultPath)}`;
}

class EnableModal extends Modal {
  constructor(app: App, private readonly path: string, private readonly canPropose: boolean, private readonly onEnable: (allow: { query: boolean; propose: boolean }) => void) { super(app); }
  override onOpen(): void {
    styleModal(this);
    const root = this.contentEl;
    root.empty();
    dialogHead(root, '开启本地 MCP', `只对当前库:${this.path}`);
    const body = root.createDiv({ cls: 'df-body df-mcp' });
    body.createEl('p', { text: '本机的 MCP 进程(由 Claude Code 或 Codex 按配置启动)通过你用户目录下的私有文件夹与插件交换请求;不开端口、不联网。只能调用插件列出的查询与业务动作,不能读写任意路径。' });
    body.createEl('p', { cls: 'df-hint', text: MCP_PRIVACY, attr: ALERT_ATTR });
    body.createEl('p', { text: '写入只能「提出」:每一项都会在这里弹出详情,由你确认或否决;调用方不能替你确认。关闭 Obsidian、运行「关闭本地 MCP」或卸载插件即停止;重启后默认关闭。' });
    body.createEl('pre', { cls: 'df-mcp-cmd', text: serverCommand(this.path) });
    const err = body.createDiv({ cls: 'df-error', attr: ALERT_ATTR });
    const { primary } = dialogActions(root, '开启查询', () => this.close());
    const go = (allow: { query: boolean; propose: boolean }): void => {
      try { this.onEnable(allow); this.close(); }
      catch (e) { err.setText(`没能开启:${e instanceof Error ? e.message : String(e)}`); }
    };
    primary.addEventListener('click', () => go({ query: true, propose: false }));
    if (this.canPropose) {
      const foot = primary.parentElement!;
      const both = foot.createEl('button', { cls: 'df-btn mcp-propose', text: '开启查询并允许提出写入' });
      both.addEventListener('click', () => go({ query: true, propose: true }));
    }
  }
  override onClose(): void { this.contentEl.empty(); }
}

class StatusModal extends Modal {
  constructor(app: App, private readonly ctl: LocalMcp) { super(app); }
  override onOpen(): void {
    styleModal(this);
    const root = this.contentEl;
    root.empty();
    const b = this.ctl.bridge;
    dialogHead(root, '本地 MCP 状态', b ? '已开启' : '未开启');
    const body = root.createDiv({ cls: 'df-body df-mcp' });
    const path = this.ctl.vaultPath();
    if (b) {
      body.createEl('p', { cls: 'mcp-state', text: `开放:查询${b.session.allow.propose ? '、写入提议(逐项确认)' : ''}。会话 ${b.session.session}。` });
    } else {
      body.createEl('p', { cls: 'mcp-state', text: '未开启。运行「开启本地 MCP」后,客户端才能连上。' });
    }
    if (path) body.createEl('pre', { cls: 'df-mcp-cmd', text: serverCommand(path) });
    body.createEl('p', { cls: 'df-hint', text: MCP_PRIVACY });
    const foot = root.createDiv({ cls: 'df-foot' });
    foot.createEl('button', { cls: 'df-btn cancel', text: '关闭' }).addEventListener('click', () => this.close());
  }
  override onClose(): void { this.contentEl.empty(); }
}
