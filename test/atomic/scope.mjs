// Live product scope. Old published suites and reports remain reproducible.
export const pendingPlatforms = [
  ['飞书',['18B','18C','18D']],
  ['钉钉',['19A']],
  ['京东网页',['35A']],
  ['淘宝网页',['36A']],
  ['BOSS 直聘',['38A']],
  ['脉脉',['39A']],
];
export const pendingIds = pendingPlatforms.flatMap(([,ids])=>ids);
export const publicIds = ['26B','26C','40B','40C'];
export const retiredIds = new Set(['47C','12','13','14A','14B','16','20A','21','23','24','35B','36B','43C']);
