/** UAV 周期性重发 active:true 的推荐间隔（毫秒）。 */
export const UAV_ALERT_RESEND_INTERVAL_MS = 5000

/** 超过该时长未收到同 key 的 active:true 则前端兜底解除（毫秒）。应大于 RESEND_INTERVAL。 */
export const UAV_ALERT_TTL_MS = 10_000

/** 前端 TTL 检查间隔（毫秒）。 */
export const UAV_ALERT_CLIENT_SWEEP_MS = 1000
