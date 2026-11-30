import type { ContentKind, CredentialField, PlatformAdapter, PlatformId, PublishResult } from './types.ts';

interface StubInput {
  id: PlatformId;
  name: string;
  shortName: string;
  seal: string;
  intended: ContentKind[];
  summary: string;
}

const reservedToken: CredentialField = {
  key: 'access_token',
  label: '预留访问凭证',
  secret: true,
  required: true,
  help: '只保存在本地数据库。当前适配器不会把这段凭证发送到任何外部地址。',
  placeholder: '留给以后的正式适配器',
};

function createStub(input: StubInput): PlatformAdapter {
  return {
    ...input,
    implemented: false,
    credentialFields: [reservedToken],
    async publish(ctx): Promise<PublishResult> {
      const token = ctx.account.credentials.access_token?.trim() ?? '';
      if (!token) {
        return {
          status: 'not_configured',
          message: `「${input.name}」还缺少预留访问凭证。未向该平台发起发布。`,
        };
      }
      return {
        status: 'not_configured',
        message: `「${input.name}」的凭证已保存在本地，但官方发布接口尚未接入。未向该平台发起任何请求。`,
      };
    },
  };
}

export const stubAdapters: PlatformAdapter[] = [
  createStub({
    id: 'xiaohongshu',
    name: '小红书',
    shortName: '小红书',
    seal: '红',
    intended: ['text', 'image', 'video'],
    summary: '计划支持图文和视频。官方发布接口尚未接入，任务不会外发。',
  }),
  createStub({
    id: 'channels',
    name: '视频号',
    shortName: '视频号',
    seal: '视',
    intended: ['video'],
    summary: '计划支持视频。官方发布接口尚未接入，任务不会外发。',
  }),
  createStub({
    id: 'bilibili',
    name: '哔哩哔哩',
    shortName: 'B站',
    seal: '哔',
    intended: ['video'],
    summary: '计划支持视频。官方发布接口尚未接入，任务不会外发。',
  }),
  createStub({
    id: 'weibo',
    name: '微博',
    shortName: '微博',
    seal: '微',
    intended: ['text', 'image', 'video'],
    summary: '计划支持图文和视频。官方发布接口尚未接入，任务不会外发。',
  }),
  createStub({
    id: 'kuaishou',
    name: '快手',
    shortName: '快手',
    seal: '快',
    intended: ['video'],
    summary: '计划支持视频。官方发布接口尚未接入，任务不会外发。',
  }),
];
