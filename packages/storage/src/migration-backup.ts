import { randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { restrictFilePermissions } from '@listening/platform';
import { hasTable } from './schema.js';
import { isJsonObject } from './state-json.js';

export function createMigrationBackup(db: DatabaseSync, filename: string, version = 1): string {
  const directory = join(dirname(filename), 'migration-backups');
  const path = join(
    directory,
    `${basename(filename)}.v${version}-${Date.now()}-${randomUUID()}.sqlite`,
  );
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    restrictFilePermissions(directory, 0o700);
    db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
    restrictFilePermissions(path);
    const backup = new DatabaseSync(path, { readOnly: true });
    try {
      const tables =
        version < 2
          ? ['application_state', 'records']
          : ['state_meta', 'state_rows', 'records', 'record_payloads'];
      if (tables.some((table) => !hasTable(backup, table)))
        throw new Error('迁移前备份缺少旧数据表');
      const stored = backup.prepare('PRAGMA user_version').get();
      if (stored?.user_version !== version) throw new Error('迁移前备份版本不一致');
    } finally {
      backup.close();
    }
    return path;
  } catch (error) {
    let cleanupDetail = '';
    try {
      unlinkSync(path);
    } catch (cleanupError) {
      if (!(isJsonObject(cleanupError) && cleanupError.code === 'ENOENT')) {
        const cleanupReason = cleanupError instanceof Error ? cleanupError.message : '未知错误';
        cleanupDetail = `；清理未完成的备份文件失败：${cleanupReason}`;
      }
    }
    const reason = error instanceof Error ? error.message : '未知错误';
    throw new Error(`创建迁移前SQLite备份失败；没有修改旧数据库：${reason}${cleanupDetail}`, {
      cause: error,
    });
  }
}
