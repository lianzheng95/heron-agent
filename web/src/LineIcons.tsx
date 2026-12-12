import type { ReactNode, SVGProps } from "react";

/**
 * Minimal single-stroke line icons for the app chrome.
 * Every icon is drawn on a 24×24 grid with one (or at most two) strokes,
 * no fill, and `currentColor` — so it inherits the surrounding text colour
 * and stays monochrome in both themes.
 */
type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number };

function Icon({ size = 16, className, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`line-icon${className ? ` ${className}` : ""}`}
      {...rest}
    >
      {children}
    </svg>
  );
}

/** 会话：一朵带尖角的对话云。 */
export function IconChat(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 4.5c4.7 0 8.5 3 8.5 6.75S16.7 18 12 18c-1.05 0-2.05-.15-2.98-.43L4.5 19.5l1.4-3.55C4.37 14.73 3.5 13.07 3.5 11.25 3.5 7.5 7.3 4.5 12 4.5Z" />
    </Icon>
  );
}

/** 关于：一个 info 圈。 */
export function IconInfo(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.2" />
      <path d="M12 11v5.2" />
      <circle cx="12" cy="8.1" r="0.9" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** 任务：一个被勾选的方框。 */
export function IconTask(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M20 11.5V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9" />
      <path d="m8.5 11 3 3L20 5.5" />
    </Icon>
  );
}

/** 工作台：一台小电脑。 */
export function IconComputer(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.5" y="4.5" width="17" height="11.5" rx="1.8" />
      <path d="M12 16v3.5M8.5 19.5h7" />
    </Icon>
  );
}

/** 收藏：一笔五角星。 */
export function IconStar(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m12 3.8 2.5 5.1 5.6.8-4.05 3.95.95 5.6L12 16.6l-5 2.65.95-5.6L3.9 9.7l5.6-.8L12 3.8Z" />
    </Icon>
  );
}

/** 持续关注型任务：一只眼睛。 */
export function IconWatch(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </Icon>
  );
}

/** 定时任务：时钟。 */
export function IconClock(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Icon>
  );
}

/** 简报：一页文稿。 */
export function IconBrief(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 3.5h8.5L19 8v12.5H6Z" />
      <path d="M9 12h7M9 15.5h5" />
    </Icon>
  );
}

/** 用户配置：人像。 */
export function IconUser(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5" />
    </Icon>
  );
}

/** 切换用户：双向箭头。 */
export function IconSwitch(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 8.5h15l-3.5-3.5" />
      <path d="M20 15.5H5L8.5 19" />
    </Icon>
  );
}

/** 自进化：首尾相接的循环。 */
export function IconEvolve(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4v3.2h-3.2" />
    </Icon>
  );
}

/** 运行监控：心电脉冲线。 */
export function IconPulse(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 12h4l2.5-6 5 12 2.5-6h4" />
    </Icon>
  );
}

/** 置顶：图钉。 */
export function IconPin(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 4h6l-1 5 3 3H7l3-3-1-5ZM12 12v8" />
    </Icon>
  );
}

/** 重命名：笔。 */
export function IconPencil(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15.5 5.5 18.5 8.5 8.5 18.5H5.5v-3Z" />
    </Icon>
  );
}

/** 删除：叉。 */
export function IconClose(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </Icon>
  );
}

/** 折叠指示：右向箭头，展开时旋转 90°。 */
export function IconChevron(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m9.5 6.5 5.5 5.5-5.5 5.5" />
    </Icon>
  );
}

/** 通知：铃。 */
export function IconBell(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15L6 16.5ZM10 20.5h4" />
    </Icon>
  );
}

/** 浅色主题：太阳。 */
export function IconSun(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4" />
    </Icon>
  );
}

/** 深色主题：月牙。 */
export function IconMoon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10Z" />
    </Icon>
  );
}

/** 跟随系统：半满的圆。 */
export function IconAuto(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 4v16" />
    </Icon>
  );
}

/** 桌宠：一只简笔小鸟（鹭）。 */
export function IconPet(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 20l1.5-5M14 20l-1-5M5 12.5c2.5 2.5 8.5 3.5 12-1.5l-1.5-5.5c1.5-1 3-1 4.5 0l-3 1" />
    </Icon>
  );
}

/** 在线文档：带折角的文稿页。 */
export function IconDoc(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 3.5h7.5L18 7.5v13h-11.5Z" />
      <path d="M13.5 3.5v4.5H18M9 12h6M9 15.5h6" />
    </Icon>
  );
}

/** 在线表格：网格。 */
export function IconSheet(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="1.6" />
      <path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15M15 4.5v15" />
    </Icon>
  );
}

/** 在线演示：投影画布。 */
export function IconSlides(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4.5" width="18" height="12" rx="1.8" />
      <path d="M12 16.5v3M8.5 19.5h7M7 12l3-3 2.5 2.5L17 7.5" />
    </Icon>
  );
}

/** 生活订阅：一个装着机票/餐袋/职位的随身包。 */
export function IconLife(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4.5 8.5h15l-1 11h-13Z" />
      <path d="M9 8.5V7a3 3 0 0 1 6 0v1.5M8.5 12.5h7M8.5 15.5h4.5" />
    </Icon>
  );
}
