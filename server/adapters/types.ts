export const PLATFORM_IDS = ['douyin', 'xiaohongshu', 'channels', 'bilibili', 'weibo', 'kuaishou'] as const;

export type PlatformId = (typeof PLATFORM_IDS)[number];

export type ContentKind = 'text' | 'image' | 'video';

export interface CredentialOption {
  value: string;
  label: string;
}

export interface CredentialField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  help: string;
  placeholder?: string;
  /** 由系统写入，表单不提供输入框。 */
  generated?: boolean;
  options?: CredentialOption[];
}

export interface MediaRef {
  id: string;
  kind: 'image' | 'video';
  absolutePath: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface PublishContext {
  account: {
    id: string;
    displayName: string;
    credentials: Record<string, string>;
  };
  work: {
    id: string;
    title: string;
    body: string;
    media: MediaRef[];
  };
  fetchImpl: typeof fetch;
  /** 抖音创作者中心会话目录。只有浏览器发布会用到。 */
  douyinSessionsRoot?: string;
  /** 测试注入。正式环境不传，会打开本机 Chrome。 */
  createDouyinBrowser?: () => Promise<import('./douyin-browser.ts').CreatorActions>;
}

export interface PublishResult {
  status: 'published' | 'failed' | 'not_configured' | 'needs_login';
  message: string;
  externalId?: string;
  /** 页面已明确表示投稿提交，但没有给出作品编号。 */
  confirmedWithoutExternalId?: boolean;
}

export interface PlatformAdapter {
  id: PlatformId;
  name: string;
  shortName: string;
  seal: string;
  summary: string;
  implemented: boolean;
  intended: ContentKind[];
  credentialFields: CredentialField[];
  publish(ctx: PublishContext): Promise<PublishResult>;
}
