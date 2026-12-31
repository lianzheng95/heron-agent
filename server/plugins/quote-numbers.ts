// Work on the exact decimal representation of the finite numbers decoded
// from JSON. Do not introduce binary product rounding before display.
function decimal(value:number){
  if(!Number.isFinite(value)||value<0)throw new Error("无效的换算数值。");
  const [mantissa,exp]=String(value).split("e");
  const [whole,fraction=""]=mantissa.split(".");
  const shift=Number(exp??0)-fraction.length;
  const digits=BigInt(whole+fraction);
  return {n:digits*10n**BigInt(Math.max(shift,0)),d:10n**BigInt(Math.max(-shift,0))};
}

function format(n:bigint,places:number){
  if(!places)return String(n);
  const s=String(n).padStart(places+1,"0");
  return s.slice(0,-places)+"."+s.slice(-places);
}

export function decimalProduct(left:number,right:number){
  const a=decimal(left),b=decimal(right);
  return format(a.n*b.n,String(a.d*b.d).length-1);
}

// For the delivery check use the displayed price as a second input.
// A rounded rate multiplied by a large contract can differ by whole units.
export function quoteCents(amount:number,rate:number){
  const a=decimal(amount),b=decimal(rate);
  return (a.n*b.n*200n+a.d*b.d)/(2n*a.d*b.d);
}

export function quoteDisplay(rate:number,move:number,places:number){
  if(!Number.isInteger(places)||places<0||places>12||Math.abs(move)>=100)throw Error("无效的报价精度或幅度");
  const q=decimal(rate),p=decimal(Math.abs(move)),unit=p.d*100n;
  const factor=unit+(move<0?-p.n:p.n);
  const rounded=(x:bigint,y:bigint,n:number)=>format((2n*x*10n**BigInt(n)+y)/(2n*y),n);
  return {
    rate:rounded(q.n*factor,q.d*unit,places),
    divisor:format(unit+p.n,String(unit).length-1).replace(/(\.\d*?)0+$/,"$1").replace(/\.$/,""),
    inverseRate:rounded(q.n*unit,q.d*(unit+p.n),places),
    inverseChange:rounded(100n*p.n,unit+p.n,2),
  };
}

// The sign belongs to the quoted rate. An opposite change in its reciprocal
// is a different scenario. Round each value only once, at the display edge.
export function quoteScenarios(amount:number,rate:number,percent:number){
  if(amount<=0||rate<=0||percent<=0||percent>=100)throw new Error("汇率、金额或变动幅度无效。");
  const a=decimal(amount),b=decimal(rate),p=decimal(percent);
  const n=a.n*b.n,d=a.d*b.d,unit=p.d*100n;
  const money=(x:bigint,y:bigint)=>format((x*200n+y)/(2n*y),2);
  return {
    percent,
    directDown:{total:money(n*(unit-p.n),d*unit),decrease:money(n*p.n,d*unit)},
    directUp:{total:money(n*(unit+p.n),d*unit),increase:money(n*p.n,d*unit)},
    reciprocalUp:{total:money(n*unit,d*(unit+p.n)),decrease:money(n*p.n,d*(unit+p.n))},
  };
}
