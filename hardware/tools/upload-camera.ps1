# 一步一步帶你上傳鏡頭程式，再測試 Wi-Fi 和串流。先關掉其他使用 COM 埠的程式。
param([string]$Sketch = 'on-boards-now\amb82_camera', [string]$Port = 'COM5')
$s=$env:TEMP; $dir=Join-Path (Split-Path $PSScriptRoot) $Sketch; $stop=(Get-Date).AddMinutes(90)
$cli="$env:LOCALAPPDATA\Programs\arduino-ide\resources\app\lib\backend\resources\arduino-cli.exe"
$fq='realtek:AmebaPro2:Ameba_AMB82-MINI:09_Ard_logs=DisableAllLogs,10_system_mm_logs=DisableVidAndNNLogs,11_system_wifi_logs=DisableWiFiLogs'
function Set-Status($t){ [IO.File]::WriteAllText("$s\petlingo-status.txt",$t); "$(Get-Date -Format T) $($t.Split("`n")[0])" }
function Read-Board($send,$ms){ $r=''; $p=New-Object System.IO.Ports.SerialPort $Port,115200,'None',8,'One'
  try { $p.Open(); $p.DiscardInBuffer(); if($send){$p.Write($send)}; $e=(Get-Date).AddMilliseconds($ms); while((Get-Date) -lt $e){ Start-Sleep -Milliseconds 100; $r+=$p.ReadExisting() } } catch {} finally { try{ if($p.IsOpen){$p.Close()} }catch{} }
  $r }
if(-not (Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object CommandLine -match 'guide-window')){ $i=New-Object Diagnostics.ProcessStartInfo 'powershell.exe',"-NoProfile -STA -ExecutionPolicy Bypass -File `"$PSScriptRoot\guide-window.ps1`""; $i.UseShellExecute=$false; $i.CreateNoWindow=$true; [void][Diagnostics.Process]::Start($i) }
$again=''
while((Get-Date) -lt $stop){
  Set-Status "${again}第 1 步：進入上傳模式`n`n按住 UART DOWNLOAD 不放，`n按一下 RESET 再放開，`n最後放開 UART DOWNLOAD。`n`n成功時這個畫面會自己改變。"
  while((Get-Date) -lt $stop){ if((Read-Board "ping`n" 700) -match '^\s*ping'){break}; Start-Sleep -Milliseconds 1500 }
  if((Get-Date) -ge $stop){ break }
  Set-Status "第 2 步：上傳中，請等約 1 分鐘`n`n不要碰按鍵，也不要拔線。"
  $out=(& $cli compile --upload -p $Port --fqbn $fq $dir --no-color) -join "`n"
  if($out -match 'upload success' -and $out -notmatch 'upload fail'){ 'uploaded'; break }
  'upload failed'; $again="剛才上傳失敗，請再做一次。`n"
}
if((Get-Date) -ge $stop){ 'RESULT: timed out'; exit 0 }
Set-Status "第 3 步：上傳完成`n`n請只按一下 RESET，`n不要碰 UART DOWNLOAD。"
$log=''; $seen=$null
while((Get-Date) -lt $stop){
  $log+=Read-Board $null 4000; [IO.File]::WriteAllText("$s\petlingo-board.log",$log)
  if(-not $seen -and $log -match 'WIFI trying|CAM ip=|Boot Loader'){ $seen=Get-Date; Set-Status "鏡頭啟動了，正在連 Wi-Fi，可能要 1 到 2 分鐘。`n`n請把鏡頭放好，不要再按按鍵。" }
  if($log -match 'CAM ip=(\d+\.\d+\.\d+\.\d+)'){ break }
  if($seen -and ((Get-Date)-$seen).TotalSeconds -gt 240){ break }
}
$x=$log -replace '[^\x20-\x7e\r\n]','.'; $x.Substring([Math]::Max(0,$x.Length-1500))
if($log -notmatch 'CAM ip=(\d+\.\d+\.\d+\.\d+)'){ Set-Status "鏡頭還沒連上 Wi-Fi。`n`n請看 README 的「鏡頭連不上 Wi-Fi」，這個視窗可以關掉。"; 'RESULT: no Wi-Fi'; exit 0 }
$ip=$Matches[1]; "camera address $ip"
curl.exe -s -m 10 -o "$s\petlingo-wifi.jpg" -w "photo http=%{http_code} bytes=%{size_download} time=%{time_total}\n" "http://$ip/photo.jpg"
curl.exe -s -m 10 -o "$s\petlingo-stream.bin" -w "stream http=%{http_code} bytes=%{size_download} time=%{time_total}\n" "http://$ip/stream"
$n=0; if(Test-Path "$s\petlingo-stream.bin"){ $n=[regex]::Matches([Text.Encoding]::GetEncoding(28591).GetString([IO.File]::ReadAllBytes("$s\petlingo-stream.bin")),'Content-Length: ').Count }
"frames in 10 s: $n"
if($n -gt 0){ Set-Status "完成！鏡頭已連上 Wi-Fi，串流正常。`n`n這個視窗可以關掉。" } else { Set-Status "鏡頭連上 Wi-Fi，但還收不到畫面。`n`n請看 README 的「鏡頭連不上 Wi-Fi」。" }
'RESULT: tested'
