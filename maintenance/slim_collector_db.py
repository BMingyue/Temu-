"""Report or reclaim old collector archives in an explicitly chosen SQLite DB."""
import argparse
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import shutil
import sqlite3
import sys
import tempfile

if __package__ in (None, ''):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from collector import PATHS, archive_candidates


def database_size(db, path):
    pages = db.execute('PRAGMA page_count').fetchone()[0]
    page_size = db.execute('PRAGMA page_size').fetchone()[0]
    free_pages = db.execute('PRAGMA freelist_count').fetchone()[0]
    return {
        'database_bytes': pages * page_size,
        'free_page_bytes': free_pages * page_size,
        'file_bytes': path.stat().st_size,
    }


def verify(db):
    result = [row[0] for row in db.execute('PRAGMA integrity_check')]
    if result != ['ok']:
        raise ValueError('数据库完整性校验失败：' + ', '.join(result[:10]))
    return 'ok'


def report(db, path, cutoff):
    protected = db.execute('''SELECT archive.id, archive.observed_at, archive.source_path,
                                snapshot.dataset, snapshot.mall_id
        FROM collector_snapshots AS snapshot JOIN collector_payloads AS archive
        ON archive.id=snapshot.batch_id ORDER BY snapshot.mall_id, snapshot.dataset, archive.observed_at''')
    result = {
        'db': str(path), 'cutoff_utc': cutoff, 'before': database_size(db, path),
        'protected': [dict(row) for row in protected], 'paths': {},
    }
    for source in PATHS:
        query, params = archive_candidates(source, cutoff)
        count, size = db.execute(f'''SELECT count(*), coalesce(sum(length(CAST(body AS BLOB))), 0)
            FROM collector_payloads WHERE rowid IN ({query})''', params).fetchone()
        result['paths'][source] = {'removable_rows': count, 'estimated_payload_bytes': size}
    result['removable_rows'] = sum(entry['removable_rows'] for entry in result['paths'].values())
    result['estimated_reclaim_bytes'] = result['before']['free_page_bytes'] + sum(
        entry['estimated_payload_bytes'] for entry in result['paths'].values())
    return result


def source_signature(path):
    # In WAL mode a checkpoint can replace the journal generation even if the
    # file is the same size. Include the WAL header (salts) in the signature.
    result = {}
    for suffix, header_size in (('', 100), ('-wal', 32), ('-journal', 28)):
        source = Path(str(path) + suffix)
        try:
            with source.open('rb') as stream:
                header = stream.read(header_size)
                stat = source.stat()
        except FileNotFoundError:
            if suffix == '':
                raise
            continue
        result[suffix] = (stat.st_size, stat.st_mtime_ns, header)
    return result


def dry_report(path, cutoff):
    # mode=ro alone creates -wal/-shm next to a checkpointed WAL database.
    # immutable avoids that, but ignores pending WAL commits. For a live journal
    # let SQLite recover a private snapshot; never open the source for writing.
    for _ in range(3):
        signature = source_signature(path)
        journals = [suffix for suffix in ('-wal', '-journal') if signature.get(suffix, (0,))[0]]
        if journals:
            with tempfile.TemporaryDirectory(prefix='collector-dry-run-') as folder:
                copy = Path(folder, 'snapshot.sqlite')
                try:
                    shutil.copyfile(path, copy)
                    for suffix in journals:
                        shutil.copyfile(str(path) + suffix, str(copy) + suffix)
                except FileNotFoundError:
                    continue
                if source_signature(path) != signature:
                    continue
                # Opening the private copy normally includes pending WAL frames
                # or rolls back an interrupted rollback-journal transaction.
                with closing(sqlite3.connect(copy.as_uri() + '?mode=rw', uri=True)) as db:
                    result = read_report(db, path, cutoff)
                result['source_read'] = 'private_journal_snapshot'
                return result
        else:
            with closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)) as db:
                try:
                    result = read_report(db, path, cutoff)
                except sqlite3.DatabaseError:
                    if source_signature(path) != signature:
                        continue
                    raise
            if source_signature(path) == signature:
                result['source_read'] = 'immutable'
                return result
    raise RuntimeError('统计期间数据库持续变化，请在上传间隙重试或对 SQLite 一致备份执行统计')


def read_report(db, path, cutoff):
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA temp_store=MEMORY')
    db.execute('PRAGMA query_only=ON')
    db.execute('BEGIN')
    result = report(db, path, cutoff)
    result['mode'] = 'dry-run'
    return result


def allow_archive_deletion(action, table, column, database, trigger):
    if action in (sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE):
        if action != sqlite3.SQLITE_DELETE or table != 'collector_payloads' or trigger:
            return sqlite3.SQLITE_DENY
    return sqlite3.SQLITE_OK


def run(path, apply=False):
    path = Path(path).resolve(strict=True)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=35)).isoformat()
    if not apply:
        return dry_report(path, cutoff)
    with closing(sqlite3.connect(f'{path.as_uri()}?mode=rw', uri=True, timeout=20)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA temp_store=MEMORY')
        with db:
            db.execute('BEGIN IMMEDIATE')
            verify(db)
            result = report(db, path, cutoff)
            result['mode'] = 'apply'
            db.set_authorizer(allow_archive_deletion)
            for source, entry in result['paths'].items():
                query, params = archive_candidates(source, cutoff)
                deleted = db.execute(f'DELETE FROM collector_payloads WHERE rowid IN ({query})', params).rowcount
                if deleted != entry['removable_rows']:
                    raise RuntimeError(f'{source} 统计与删除数量不一致，本次删除已回滚')
            result['deleted_rows'] = result['removable_rows']
        db.set_authorizer(None)
        result['integrity_before'] = 'ok'
        try:
            db.execute('VACUUM')
            result['integrity_after'] = verify(db)
        except (sqlite3.Error, ValueError) as error:
            raise RuntimeError(f"已提交清理 {result['deleted_rows']} 条报文，压缩或压缩后校验失败：{error}") from error
        result['after'] = database_size(db, path)
        result['reclaimed_bytes'] = result['before']['database_bytes'] - result['after']['database_bytes']
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', required=True, type=Path)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--dry-run', action='store_true', help='只读统计可清理报文与活跃快照')
    action.add_argument('--apply', action='store_true', help='校验、清理历史原始报文并执行 VACUUM')
    args = parser.parse_args()
    try:
        result = run(args.db, args.apply)
    except (OSError, ValueError, sqlite3.Error, RuntimeError) as error:
        parser.exit(1, f'归档维护失败：{error}\n')
    print(json.dumps(result, ensure_ascii=True, indent=2))


if __name__ == '__main__':
    main()
