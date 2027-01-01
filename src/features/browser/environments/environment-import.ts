import { fallbackFingerprintDefaults } from '../profile-editor/fingerprint-defaults';
import { randomFingerprintPatch } from '../profile-editor/random-fingerprint';
import { emptyForm } from '../profile-editor/types';
import { normalizeProfileGroup } from '../profiles/group-utils';
import { parseHostPortInput } from '../proxy-core/proxy-form-utils';
import { listRemoteProxies } from '../remote-proxies/api';
import type { RemoteProxyResource } from '../remote-proxies/types';
import { listRemoteEnvironments } from './api';
import { environmentFormToPayload, startupTabsError } from './environment-form';
import { groupFilterAll, groupFilterUngrouped } from './environment-utils';
import { readEnvironmentFile } from './import-file';
import type {
  RemoteEnvironmentPayload,
  RemoteListParams,
  RemotePageResponse,
} from './types';

export type ImportRow =
  | { line: number; state: 'skipped'; reason: string; name?: string }
  | {
      line: number;
      state: 'ready' | 'created' | 'failed';
      selected: boolean;
      payload: RemoteEnvironmentPayload;
      failure?: string;
    };

export type ImportPreview = {
  rows: ImportRow[];
  proxies: Pick<RemoteProxyResource, 'proxy_id' | 'name'>[];
  source: string;
};

const fields = {
  name: [
    '环境名称',
    '浏览器环境名称',
    '浏览器名称',
    '账号名称',
    '帐号名称',
    '店铺名称',
    '店铺账号名称',
    '店铺名',
    '账号名',
    '环境名',
    'profilename',
    'name',
  ],
  id: [
    'id',
    'profileid',
    'envid',
    '环境id',
    '浏览器环境id',
    '账号id',
    '店铺id',
    '店铺账号id',
  ],
  number: [
    'accid',
    'serialnumber',
    '环境编号',
    '浏览器环境编号',
    '账号编号',
    '店铺编号',
    '编号',
  ],
  group: [
    'group',
    'groupname',
    '分组',
    '分组名',
    '分组名称',
    '所属分组',
    '账号分组',
    '店铺分组',
    '环境分组',
    '账号分组名称',
  ],
  remark: [
    'remark',
    'remarks',
    'note',
    '备注',
    '备注信息',
    '店铺备注',
    '账号备注',
    '环境备注',
  ],
  tabs: [
    'tab',
    'tabs',
    'openurl',
    'openurls',
    'starturl',
    'url',
    '网址',
    '启动页',
    '启动网址',
    '打开网址',
    '打开网页',
    '标签页',
    '店铺网址',
    '平台网址',
    '登录网址',
    '平台地址',
  ],
  platform: ['platform', '平台', '平台域名', '站点域名', '店铺平台', '站点'],
  proxy: ['proxy', '代理', '代理信息', '代理地址'],
  proxyType: ['proxytype', '代理类型', '代理协议'],
  proxyName: [
    'proxyname',
    '代理名称',
    '设备名称',
    '绑定设备',
    '网络设备',
    '设备名',
    '绑定设备名称',
  ],
  proxyRef: [
    'proxyid',
    '代理id',
    '设备id',
    '设备ip',
    '网络资源地址',
    '代理ip',
    'proxyhost',
    'proxyurl',
  ],
  ua: ['ua', 'useragent', '用户代理'],
  resolution: ['resolution', '分辨率', '窗口分辨率', '屏幕分辨率'],
};

type Column = keyof typeof fields;

function headerColumns(cells: string[]) {
  const header = cells.map((cell) =>
    cell
      .trim()
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s_*-]/g, '')
      .replace(/\((必填|选填|非必填)\)$/, ''),
  );
  const columns = new Map<Column, number[]>();
  for (const key of Object.keys(fields) as Column[]) {
    const indices = fields[key]
      .map((name) => header.indexOf(name))
      .filter((index) => index !== -1);
    if (indices.length) columns.set(key, indices);
  }
  const ziniao = header.some((name) =>
    /^(店铺|账号|帐号|绑定设备|设备名称)/.test(name),
  );
  const ads =
    header.includes('accid') ||
    header.includes('proxytype') ||
    (header.includes('name') &&
      header.some((key) =>
        ['id', 'group', 'remark', 'tab', 'platform', 'resolution'].includes(
          key,
        ),
      ));
  if (!columns.has('name') && !(columns.has('number') && (ads || ziniao)))
    return;
  if (header[columns.get('name')?.[0] ?? -1] === 'name' && !ads && !ziniao)
    return;
  return {
    columns,
    source: ads ? 'AdsPower' : ziniao ? '紫鸟' : '浏览器环境',
    prefix: ads ? 'ads' : ziniao ? 'ziniao' : 'import',
  };
}

function startupTabs(text: string, platform: string) {
  if (text) {
    return text
      .split(/[\r\n]+|[,，;；]\s*(?=https?:\/\/)/i)
      .map((value) => value.trim())
      .filter(Boolean);
  }
  if (/^https?:\/\//i.test(platform)) return [platform];
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(platform)
    ? ['https://' + platform]
    : [];
}

function networkFor(
  get: (key: Column) => string,
  proxies: RemoteProxyResource[],
): Pick<RemoteEnvironmentPayload, 'proxy_id' | 'status'> {
  const address = get('proxy');
  const type = get('proxyType').toLowerCase();
  const name = get('proxyName');
  const direct =
    /^(no[_ ]?proxy|none|direct|local|本机网络|本地网络|直连|无代理|无|0|-)$/i;
  if (
    [address, type, name, get('proxyRef')].every((v) => !v || direct.test(v))
  ) {
    return { proxy_id: null, status: '0' };
  }

  // External IDs are local to their provider and never identify a team proxy.
  const endpoint = parseHostPortInput(address);
  const matches = proxies.filter((proxy) => {
    if (type && proxy.type !== type) return false;
    if (endpoint) {
      return (
        (!endpoint.type || endpoint.type === proxy.type) &&
        endpoint.host.toLowerCase() === proxy.host?.toLowerCase() &&
        Number(endpoint.port) === proxy.port &&
        (!endpoint.username || endpoint.username === proxy.username)
      );
    }
    return !address && name && proxy.name === name;
  });
  return matches.length === 1
    ? { proxy_id: matches[0].proxy_id, status: '0' }
    : { proxy_id: null, status: '1' };
}

async function allTeamPages<T>(
  list: (params: RemoteListParams) => Promise<RemotePageResponse<T>>,
  teamId: number,
  signal: AbortSignal,
) {
  const records: T[] = [];
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const result = await list({ team_id: teamId, page_size: 100, page });
    records.push(...result.list);
    if (!result.list.length || records.length >= result.total) return records;
  }
}

export async function prepareImport(
  file: File,
  teamId: number,
  canListProxies: boolean,
  signal: AbortSignal,
): Promise<ImportPreview> {
  const records = await readEnvironmentFile(file);
  let headerIndex = 0;
  let mapping;
  for (; headerIndex < Math.min(records.length, 20); headerIndex++) {
    mapping = headerColumns(records[headerIndex].cells);
    if (mapping) break;
  }
  if (!mapping) {
    throw new Error('未识别环境表头，请导出环境名称、账号名称或店铺名称列');
  }
  const header = records[headerIndex].cells;
  const { columns, prefix, source } = mapping;
  const data = records.slice(headerIndex + 1);
  if (!data.length) throw new Error('表头下没有可导入的环境');
  if (data.length > 2000)
    throw new Error('一次最多导入 2000 条环境，请拆分文件');

  const [existing, teamProxies] = await Promise.all([
    allTeamPages(listRemoteEnvironments, teamId, signal),
    canListProxies ? allTeamPages(listRemoteProxies, teamId, signal) : [],
  ]).catch(() => {
    throw new Error('无法读取团队环境或代理，请稍后重试');
  });
  const proxies = teamProxies.filter(
    (p) => p.status === '0' && p.type !== 'no_proxy',
  );
  const keys = new Set(
    existing.map((item) => item.environment_key.toLowerCase()),
  );
  const numbers = new Set(
    existing.map((item) => item.environment_no?.toLowerCase()),
  );
  const nameKey = (name: string, group?: string | null) =>
    JSON.stringify([normalizeProfileGroup(group), name.trim()]).toLowerCase();
  const names = new Set(
    existing.map((item) => nameKey(item.name, item.group_key)),
  );
  const isWorkbook = /\.xlsx$/i.test(file.name);
  const batch = Date.now().toString(36);

  const rows = data.map(({ line, cells }): ImportRow => {
    const skip = (reason: string): ImportRow => ({
      line,
      state: 'skipped',
      reason,
    });
    if (!isWorkbook && cells.length !== header.length)
      return skip('列数与表头不一致');
    function get(key: Column) {
      for (const index of columns.get(key) ?? []) {
        const value = cells[index]?.trim();
        if (value) return value;
      }
      return '';
    }
    const number = get('number');
    const id = get('id') || number;
    const name = get('name') || (id ? source + ' ' + (number || id) : '');
    const group = get('group');
    const remark = get('remark');
    if (!name) return skip('缺少名称和编号');
    if (group === groupFilterAll || group === groupFilterUngrouped) {
      return skip('请修改保留的分组名');
    }
    if (
      Array.from(name).length > 128 ||
      Array.from(number).length > 80 ||
      Array.from(group).length > 80 ||
      Array.from(remark).length > 500
    )
      return skip('名称、编号、分组或备注过长');

    const stableId = /^[a-z0-9_-]{1,54}$/i.test(id);
    const key = prefix + '-' + (stableId ? id : batch + '-' + line);
    const label = nameKey(name, group);
    if (
      keys.has(key.toLowerCase()) ||
      (number && numbers.has(number.toLowerCase())) ||
      (!stableId && names.has(label))
    ) {
      return { line, name, state: 'skipped', reason: '环境重复' };
    }

    const tabs = startupTabs(get('tabs'), get('platform'));
    const error = startupTabsError(tabs);
    if (error) return skip(error);
    const resolution = get('resolution').replace(/\s*[×xX*]\s*/, 'x');
    const screen = /^\d{2,5}x\d{2,5}$/.test(resolution) ? resolution : '';
    const ua = get('ua');
    if (ua.length > 1024 || /[\p{Cc}]/u.test(ua)) return skip('UA 格式无效');

    const form = {
      ...emptyForm,
      profileId: key,
      profileNo: number,
      name,
      groupId: group,
      remark,
    };
    const payload = environmentFormToPayload(
      {
        ...form,
        ...randomFingerprintPatch(form, fallbackFingerprintDefaults),
        userAgent: ua,
        screenMode: screen ? 'manual' : 'real',
        screenResolution: screen,
        tabs: tabs.join('\n'),
      },
      teamId,
    );
    keys.add(key.toLowerCase());
    if (number) numbers.add(number.toLowerCase());
    names.add(label);
    return {
      line,
      state: 'ready',
      selected: true,
      payload: { ...payload, ...networkFor(get, proxies) },
    };
  });
  return {
    rows,
    source,
    proxies: proxies.map(({ proxy_id, name }) => ({ proxy_id, name })),
  };
}
