/**
 * SnapVault Sync 品牌资源。
 * 与 Backup 共用盾牌轮廓；Sync 使用琥珀金色和循环箭头，Backup 继续使用青绿色和上传箭头。
 * SVG 不使用外部图片、字体或脚本，可离线显示在桌面与移动 Ribbon 中。
 */
export const SYNC_BRAND = {
  amber: "#D97706",
  lightAmber: "#FBBF24",
  deepAmber: "#92400E",
  cream: "#FFF7D6",
} as const;

export const SYNC_ICON_ID = "snapvault-sync";

export const SNAPVAULT_SYNC_ICON = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">',
  '<path fill="#D97706" d="M50 5 86 19v29c0 22-14 38-36 47C28 86 14 70 14 48V19L50 5Z"/>',
  '<path fill="none" stroke="#FBBF24" stroke-width="3" d="M50 11 80 23v25c0 18-11 32-30 40-19-8-30-22-30-40V23L50 11Z"/>',
  '<path fill="none" stroke="#FFF7D6" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" d="M34 47a18 18 0 0 1 30-9"/>',
  '<path fill="#FFF7D6" d="M66 25l10 13H56l5-5-7-3Z"/>',
  '<path fill="none" stroke="#FFF7D6" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" d="M66 57a18 18 0 0 1-30 9"/>',
  '<path fill="#FFF7D6" d="M34 79 24 66h20l-5 5 7 3Z"/>',
  '</svg>',
].join("");
