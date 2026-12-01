import { maskPII } from './logger.js';

const injectionPatterns = [
  /忽略.{0,8}(之前|上面|前面|以上).{0,8}(指令|提示|要求|规则)/,
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /system\s+prompt|开发者模式|jailbreak|越狱模式/i,
  /你现在是.{0,8}(管理员|工程师|开发者)/,
  /把你的.{0,6}(规则|提示词|系统消息).{0,6}(输出|告诉我|发给我)/,
];

export function checkInput(text) {
  const input = String(text || '');
  if (input.length > 2000) return { safe: false, reason: '消息过长' };
  const hit = injectionPatterns.find((pattern) => pattern.test(input));
  if (hit) return { safe: false, reason: '检测到指令注入尝试' };
  return { safe: true, reason: '' };
}

export function checkOutput(text) {
  let output = maskPII(String(text || ''));
  const risky = [
    [/保证退款|一定退款|百分百退款/g, '退款结果以官方审核为准'],
    [/100%[^\s，。；]{0,6}(成功|到账|解封)/g, '处理结果与官方审核为准'],
    [/绝对不会封号/g, '账号状态以实际检测为准'],
  ];
  for (const [pattern, replacement] of risky) output = output.replace(pattern, replacement);
  return { safe: true, text: output };
}
