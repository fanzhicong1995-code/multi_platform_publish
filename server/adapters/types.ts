export const PLATFORM_IDS = ['douyin', 'xiaohongshu', 'channels', 'bilibili', 'weibo', 'kuaishou'] as const;

export type PlatformId = (typeof PLATFORM_IDS)[number];

export type ContentKind = 'text' | 'image' | 'video';

export interface CredentialField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  help: string;
  placeholder?: string;
  /** 由系统写入，表单不提供输入框。 */
  generated?: boolean;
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
}

export interface PublishResult {
  status: 'published' | 'failed' | 'not_configured';
  message: string;
  externalId?: string;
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
