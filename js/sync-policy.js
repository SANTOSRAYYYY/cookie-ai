/* ===== 同步决策（纯函数，可单测）=====
 * 服务端快照与本地数据都有时：谁的时间戳更新，就以谁为准。
 */

// server: { rev, updatedAt, data }；localUpdatedAt: 本机最后修改时间
export function decideDirection(server, localUpdatedAt) {
  if (!server || server.data == null) return 'push';        // 云端为空 → 上传本机
  if (!localUpdatedAt) return 'pull';                       // 本机没数据 → 拉取云端
  return (server.updatedAt || 0) >= localUpdatedAt ? 'pull' : 'push';
}

// 409 冲突时用户的选择 → 后续动作
export function conflictAction(choice) {
  return choice === 'cloud' ? 'pull' : 'push';
}

// 网络恢复后是否自动补传。冲突还没选、或上一包还在飞时，不替用户做决定。
export function shouldAutoPush(status, hasConflict) {
  if (hasConflict) return false;
  return status !== 'syncing';
}

// 同步状态文案（设置页/首页共用）
export function syncLabel(status) {
  return {
    local: '仅本机',
    syncing: '同步中…',
    synced: '已同步',
    offline: '离线（待同步）',
    error: '待你选择',
  }[status] || '仅本机';
}
