import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { networkInterfaces } from 'node:os';
import net from 'node:net';

export function privateIP(ip) {
  return net.isIPv4(ip) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

export function candidates(adapters, interfaces) {
  const result = [];
  for (const {Name: name, InterfaceDescription, InterfaceGuid: guid} of adapters) {
    if (/vpn|tun|tap\b|virtual|vmware|hyper-v|wsl|tailscale|zerotier|wireguard|docker|loopback|虚拟|隧道/i.test(name+' '+InterfaceDescription)) continue;
    for (const {family,address,internal,cidr} of interfaces[name] || []) {
      if (family !== 'IPv4' || internal || !privateIP(address) || !cidr || result.some(i => i.address === address)) continue;
      const subnet = new net.BlockList();
      subnet.addSubnet(address, Number(cidr.split('/')[1]));
      result.push({name,address,guid,subnet});
    }
  }
  return result;
}

export async function discover() {
  const command = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $ErrorActionPreference="Stop"; ConvertTo-Json -Compress -InputObject @(Get-NetAdapter -Physical | Where-Object { $_.Status -eq "Up" -and $_.MediaType -match "802\\.3|802\\.11|Ethernet" } | Select-Object Name,InterfaceDescription,InterfaceGuid)';
  const {stdout} = await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true, timeout:12000});
  return candidates(JSON.parse(stdout),networkInterfaces());
}

export function preferred(items, config) {
  const matches = items.filter(i => i.guid && i.guid === config.guid);
  return matches.find(i => i.address === config.address) ||
    (matches.length === 1 ? matches[0] : !config.guid && items.length === 1 ? items[0] : null);
}

export function changed(config, address, port) {
  return (config.port ?? 8080) !== port || Boolean(config.address && address && config.address !== address);
}
