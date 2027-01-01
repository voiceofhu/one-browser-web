import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/responsive-dialog';
import { TablePagination } from '@/components/table-pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogActionButton } from '@/components/ui/dialog-action-button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { HttpError } from '@/lib/http';
import { CloudUploadIcon, FileImportIcon } from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';
import { useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { createRemoteEnvironment } from '../api';
import type { ImportPreview, ImportRow } from '../environment-import';
import { invalidateEnvironments } from '../queries';

type ImportTeam = {
  teamId: number;
  teamName: string;
  canListProxies: boolean;
};

type ImportState =
  | { phase: 'idle'; error?: string }
  | { phase: 'reading' }
  | { phase: 'preview' | 'saving'; preview: ImportPreview; filename: string };

const pageSize = 20;

export function EnvironmentImportButton(props: ImportTeam) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <HugeiconsIcon
          icon={FileImportIcon}
          strokeWidth={2}
          data-icon="inline-start"
        />
        导入
      </Button>
      {open && (
        <EnvironmentImportDialog {...props} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

function EnvironmentImportDialog({
  teamId,
  teamName,
  canListProxies,
  onClose,
}: ImportTeam & { onClose: () => void }) {
  const client = useQueryClient();
  const input = React.useRef<HTMLInputElement>(null);
  const operation = React.useRef<AbortController | null>(null);
  const [state, setState] = React.useState<ImportState>({ phase: 'idle' });
  const [page, setPage] = React.useState(1);
  const saving = state.phase === 'saving';
  const preview = 'preview' in state ? state.preview : null;
  const rows = preview?.rows ?? [];
  const editable = rows
    .filter((row) => row.state !== 'skipped')
    .filter((row) => row.state !== 'created');
  const selected = editable.filter((row) => row.selected);
  const created = rows.filter((row) => row.state === 'created').length;
  const failed = rows.filter((row) => row.state === 'failed').length;
  const skipped = rows.length - editable.length - created;
  const paused = selected.filter((row) => row.payload.status === '1').length;

  React.useLayoutEffect(() => () => operation.current?.abort(), []);

  async function readFile(file: File) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPage(1);
    setState({ phase: 'reading' });
    try {
      const { prepareImport } = await import('../environment-import');
      const result = await prepareImport(
        file,
        teamId,
        canListProxies,
        controller.signal,
      );
      if (!controller.signal.aborted) {
        setState({ phase: 'preview', preview: result, filename: file.name });
      }
    } catch (error) {
      setState({
        phase: 'idle',
        error:
          error instanceof Error
            ? error.message
            : '文件无法解析，请检查格式或重新导出',
      });
    } finally {
      operation.current = null;
    }
  }

  const changeRows = React.useCallback(
    (update: (row: ImportRow) => ImportRow) => {
      setState((current) =>
        'preview' in current
          ? {
              ...current,
              preview: {
                ...current.preview,
                rows: current.preview.rows.map(update),
              },
            }
          : current,
      );
    },
    [],
  );

  const replaceRow = React.useCallback(
    (next: ImportRow) => {
      changeRows((row) => (row.line === next.line ? next : row));
    },
    [changeRows],
  );

  async function save() {
    if (state.phase !== 'preview' || !selected.length || operation.current)
      return;
    const controller = new AbortController();
    operation.current = controller;
    setState({ ...state, phase: 'saving' });
    try {
      for (const row of selected) {
        if (controller.signal.aborted) break;
        try {
          await createRemoteEnvironment(row.payload);
          replaceRow({
            ...row,
            state: 'created',
            selected: false,
            failure: undefined,
          });
        } catch (error) {
          const status = error instanceof HttpError ? error.status : 0;
          const failure =
            status === 401 || status === 403
              ? '请检查登录状态和创建权限'
              : status === 409
                ? '环境重复'
                : '创建失败，请检查配置后重试';
          replaceRow({ ...row, state: 'failed', failure });
          if (!status || [401, 403, 429].includes(status) || status >= 500)
            break;
        }
      }
    } finally {
      operation.current = null;
      invalidateEnvironments(client);
      setState((current) =>
        current.phase === 'saving' ? { ...current, phase: 'preview' } : current,
      );
    }
  }

  return (
    <ResponsiveDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <ResponsiveDialogContent
        className={
          saving
            ? 'sm:max-w-4xl [&_[data-slot=dialog-close]]:hidden'
            : 'sm:max-w-4xl'
        }
      >
        <ResponsiveDialogHeader className="px-5 py-4">
          <ResponsiveDialogTitle>导入环境</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            <span>导入到团队</span> <strong>{teamName}</strong> ·{' '}
            <span>只新建环境，不覆盖已有数据</span>
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="space-y-3 px-5 py-4 text-xs">
          <input
            ref={input}
            type="file"
            hidden
            accept=".xlsx,.csv,.tsv,.txt"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void readFile(file);
            }}
          />
          {state.phase === 'reading' ? (
            <div
              className="flex items-center justify-center gap-2 py-12"
              role="status"
            >
              <Spinner /> 正在读取文件并检查重复环境
            </div>
          ) : state.phase === 'idle' ? (
            <>
              <button
                type="button"
                className="hover:bg-muted/50 focus-visible:ring-ring flex w-full flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 transition-colors focus-visible:ring-2"
                onClick={() => input.current?.click()}
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  const file = event.dataTransfer.files[0];
                  if (file) void readFile(file);
                }}
              >
                <HugeiconsIcon
                  icon={CloudUploadIcon}
                  className="text-muted-foreground size-6"
                />
                <span className="text-sm font-medium">
                  选择紫鸟、AdsPower 导出文件
                </span>
                <span className="text-muted-foreground">
                  XLSX、CSV、TSV 或 TXT，最多 10 MB、2000 条
                </span>
              </button>
              {state.error && (
                <p role="alert" className="text-destructive">
                  {state.error}
                </p>
              )}
              <p>
                紫鸟请保留账号名称或店铺名称，AdsPower 请保留 name 或 acc_id。
              </p>
              <p className="text-muted-foreground">
                Excel 读取首个非空可见工作表。文本支持带表头的列表和 AdsPower 的
                key=value 格式。
              </p>
              <p className="text-muted-foreground">
                可导入编号、名称、分组、备注、首次打开的网址、UA
                和分辨率。代理只匹配团队已保存的配置。
              </p>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <Badge variant="secondary">{state.preview.source}</Badge>
                <span className="min-w-0 truncate">{state.filename}</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  disabled={saving}
                  onClick={() => input.current?.click()}
                >
                  更换文件
                </Button>
              </div>
              <div
                className="flex flex-wrap gap-3 tabular-nums"
                aria-live="polite"
              >
                <span>已选 {selected.length}</span>
                <span className="text-success">已导入 {created}</span>
                <span className="text-muted-foreground">已跳过 {skipped}</span>
                <span
                  className={
                    failed ? 'text-destructive' : 'text-muted-foreground'
                  }
                >
                  失败 {failed}
                </span>
              </div>
              {paused > 0 && (
                <p className="text-amber-700 dark:text-amber-400">
                  {paused}{' '}
                  个环境未匹配到代理，导入后将停用。可在下方选择团队代理或明确使用本机网络。
                </p>
              )}
              <div className="overflow-hidden rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-9">
                        <Checkbox
                          aria-label="全选可导入环境"
                          checked={
                            selected.length === 0
                              ? false
                              : selected.length === editable.length
                                ? true
                                : 'indeterminate'
                          }
                          disabled={saving || !editable.length}
                          onCheckedChange={(value) =>
                            changeRows((row) =>
                              row.state === 'ready' || row.state === 'failed'
                                ? { ...row, selected: value === true }
                                : row,
                            )
                          }
                        />
                      </TableHead>
                      <TableHead>行号</TableHead>
                      <TableHead>环境名称</TableHead>
                      <TableHead>分组</TableHead>
                      <TableHead>首次打开的网址</TableHead>
                      <TableHead>代理</TableHead>
                      <TableHead>状态</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows
                      .slice((page - 1) * pageSize, page * pageSize)
                      .map((row) => (
                        <PreviewRow
                          key={row.line}
                          row={row}
                          proxies={state.preview.proxies}
                          saving={saving}
                          onChange={replaceRow}
                        />
                      ))}
                  </TableBody>
                </Table>
                {rows.length > pageSize && (
                  <TablePagination
                    currentPage={page}
                    onPageChange={setPage}
                    pageSize={pageSize}
                    total={rows.length}
                  />
                )}
              </div>
            </>
          )}
          <p className="text-muted-foreground">
            文件在本机解析，仅提交所选环境配置。不会导入密码、Cookie
            或二次验证密钥。
          </p>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter className="flex-row justify-end gap-2 px-5 py-3">
          {saving ? (
            <Button
              variant="outline"
              onClick={() => operation.current?.abort()}
            >
              当前行完成后停止
            </Button>
          ) : (
            <DialogActionButton action="cancel" onClick={onClose}>
              {created ? '完成' : '取消'}
            </DialogActionButton>
          )}
          {preview && (editable.length > 0 || saving) && (
            <DialogActionButton
              disabled={!selected.length}
              loading={saving}
              loadingText="正在导入"
              shortcut="none"
              onClick={() => void save()}
            >
              <span>导入所选</span> ({selected.length})
            </DialogActionButton>
          )}
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

const PreviewRow = React.memo(function PreviewRow({
  row,
  proxies,
  saving,
  onChange,
}: {
  row: ImportRow;
  proxies: ImportPreview['proxies'];
  saving: boolean;
  onChange: (row: ImportRow) => void;
}) {
  if (row.state === 'skipped') {
    return (
      <TableRow className="text-muted-foreground">
        <TableCell />
        <TableCell>{row.line}</TableCell>
        <TableCell className="max-w-44 truncate" title={row.name}>
          {row.name ?? '—'}
        </TableCell>
        <TableCell colSpan={4} className="whitespace-normal">
          {row.reason}
        </TableCell>
      </TableRow>
    );
  }
  const { payload } = row;
  const created = row.state === 'created';
  const network =
    payload.status === '1' ? 'paused' : String(payload.proxy_id ?? 'direct');
  const tabs = payload.tabs ?? [];
  return (
    <TableRow>
      <TableCell>
        <Checkbox
          aria-label={payload.name}
          checked={row.selected}
          disabled={saving || created}
          onCheckedChange={(value) =>
            onChange({ ...row, selected: value === true })
          }
        />
      </TableCell>
      <TableCell className="text-muted-foreground tabular-nums">
        {row.line}
      </TableCell>
      <TableCell className="max-w-44">
        <div className="truncate font-medium" title={payload.name}>
          {payload.name}
        </div>
        {payload.environment_no && (
          <div className="text-muted-foreground truncate">
            {payload.environment_no}
          </div>
        )}
        {payload.remark && (
          <div
            className="text-muted-foreground truncate"
            title={payload.remark}
          >
            {payload.remark}
          </div>
        )}
        {payload.fingerprint_config?.screenResolution && (
          <div className="text-muted-foreground">
            {payload.fingerprint_config.screenResolution}
          </div>
        )}
        {payload.fingerprint_config?.userAgent && (
          <details>
            <summary className="text-muted-foreground cursor-pointer">
              UA
            </summary>
            <div className="break-all whitespace-normal">
              {payload.fingerprint_config.userAgent}
            </div>
          </details>
        )}
      </TableCell>
      <TableCell className="max-w-24 truncate" title={payload.group_key ?? ''}>
        {payload.group_key || '未分组'}
      </TableCell>
      <TableCell className="max-w-40 whitespace-normal">
        {tabs.length ? (
          <details>
            <summary
              className="cursor-pointer truncate"
              title={tabs.join('\n')}
            >
              {tabs.length > 1 && <span>({tabs.length}) </span>}
              {new URL(tabs[0]).host}
            </summary>
            <div className="mt-1 break-all whitespace-pre-wrap">
              {tabs.join('\n')}
            </div>
          </details>
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell>
        <NativeSelect
          className="w-36"
          value={network}
          disabled={saving || created}
          aria-label="选择已保存代理"
          onChange={(event) => {
            const value = event.target.value;
            onChange({
              ...row,
              payload: {
                ...payload,
                proxy_id:
                  value === 'direct' || value === 'paused'
                    ? null
                    : Number(value),
                status: value === 'paused' ? '1' : '0',
              },
            });
          }}
        >
          <NativeSelectOption value="paused">
            停用，待配置代理
          </NativeSelectOption>
          <NativeSelectOption value="direct">本机网络</NativeSelectOption>
          {proxies.map((proxy) => (
            <NativeSelectOption key={proxy.proxy_id} value={proxy.proxy_id}>
              {proxy.name} · #{proxy.proxy_id}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </TableCell>
      <TableCell className="max-w-32 whitespace-normal">
        {created ? (
          <Badge variant="success">已导入</Badge>
        ) : row.failure ? (
          <span className="text-destructive">{row.failure}</span>
        ) : row.selected ? (
          '待导入'
        ) : (
          '未选择'
        )}
      </TableCell>
    </TableRow>
  );
});
