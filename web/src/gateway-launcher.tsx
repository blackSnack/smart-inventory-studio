import {useState} from 'react';
import {Button,Panel} from './ui';
const addressKey='studio-local-gateway-endpoint-v1';
export function gatewayEndpoint(raw:string):string|null{
  const value=raw.trim();
  // Only an explicit HTTPS endpoint accepted by the installed IP-bound Gateway.
  // Never accept credentials, paths, query strings, DNS names, or non-HTTPS URLs.
  if(!/^https:\/\/(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\]):\d{1,5}\/?$/i.test(value))return null;
  try{
    const u=new URL(value),port=Number(u.port);
    if(u.protocol!=='https:'||port<1024||port>65535||u.username||u.password||u.pathname!=='/'||u.search||u.hash)return null;
    const host=u.hostname;
    const ipv4=host.split('.').map(Number);
    const privateV4=ipv4.length===4&&ipv4.every(x=>Number.isInteger(x)&&x>=0&&x<=255)&&(ipv4[0]===10||ipv4[0]===127||ipv4[0]===192&&ipv4[1]===168||ipv4[0]===172&&ipv4[1]>=16&&ipv4[1]<=31);
    const privateV6=host==='[::1]'||/^\[f[cd][0-9a-f]{2}:/i.test(host);
    return privateV4||privateV6?u.origin+'/':null;
  }catch{return null}
}
function remembered(){try{return gatewayEndpoint(localStorage.getItem(addressKey)??'')??''}catch{return ''}}
export function GatewayLauncher(){
 const [address,setAddress]=useState(remembered),[error,setError]=useState('');
 function connect(){
  const endpoint=gatewayEndpoint(address);
  if(!endpoint){setError('请输入安装程序提供的局域网 HTTPS 地址及端口，例如 https://192.168.1.50:8443。');return}
  // Only the non-secret address is remembered. The browser navigates to the
  // local origin; all subsequent authentication and APIs happen there.
  try{localStorage.setItem(addressKey,endpoint)}catch{}
  window.location.assign(endpoint);
 }
 return <Panel variant="surface" className="space-y-3">
  <h3 className="font-semibold">本地 Gateway</h3>
  <p className="text-sm text-muted">当前为公开演示版，未连接真实库存。</p>
  <form className="space-y-3" noValidate onSubmit={e=>{e.preventDefault();connect()}}>
   <label className="block">Gateway HTTPS 地址<input className="w-full" type="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="https://192.168.1.50:8443" value={address} onChange={e=>{setAddress(e.target.value);setError('')}} aria-invalid={!!error}/></label>
   {error&&<p role="alert" className="text-sm text-warn">{error}</p>}
   <Button type="submit" className="w-full">保存地址并连接 Gateway</Button>
  </form>
  <p className="text-sm text-muted">使用 Windows 安装程序显示的 HTTPS 地址（gateway.endpoint.txt）。手机与电脑须在同一局域网，并先信任安装程序导出的 CA。连接后在本地页面登录并配置 InvenTree 和 AI Agent。</p>
  <div className="flex flex-wrap gap-2"><Button asChild variant="secondary"><a href="https://github.com/blackSnack/smart-inventory-studio/releases">下载 Windows Gateway</a></Button>{address&&<Button variant="ghost" onClick={()=>{try{localStorage.removeItem(addressKey)}catch{}setAddress('');setError('')}}>清除地址</Button>}</div>
 </Panel>
}
