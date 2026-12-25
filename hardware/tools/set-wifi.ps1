# Wi-Fi 名稱要一模一樣，包括大小寫和前後的空白。
param([string]$Sketch = 'on-boards-now\amb82_camera')
# 開一個小視窗，讓你輸入 Wi-Fi 名稱和密碼，並存進鏡頭程式資料夾的 wifi_secret.h。內容只留在這台電腦。
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$file = Join-Path (Join-Path (Split-Path $PSScriptRoot) $Sketch) 'wifi_secret.h'
$form = New-Object Windows.Forms.Form -Property @{ Text='PetLingo 鏡頭 Wi-Fi 設定'; ClientSize='400,190'; StartPosition='CenterScreen'; TopMost=$true; FormBorderStyle='FixedDialog'; MaximizeBox=$false; Font=(New-Object Drawing.Font 'Microsoft JhengHei UI',11) }
$l1 = New-Object Windows.Forms.Label -Property @{ Text='Wi-Fi 名稱'; Location='16,20'; AutoSize=$true }
$name = New-Object Windows.Forms.TextBox -Property @{ Location='120,17'; Width=260 }
$l2 = New-Object Windows.Forms.Label -Property @{ Text='Wi-Fi 密碼'; Location='16,62'; AutoSize=$true }
$pass = New-Object Windows.Forms.TextBox -Property @{ Location='120,59'; Width=260 }
$note = New-Object Windows.Forms.Label -Property @{ Location='16,98'; Size='370,24'; ForeColor='Firebrick' }
$ok = New-Object Windows.Forms.Button -Property @{ Text='儲存'; Location='280,134'; Size='100,38' }
$ok.Add_Click({
  if ($name.Text.Length -lt 1 -or $name.Text.Length -gt 32) { $note.Text = '請輸入 Wi-Fi 名稱。'; return }
  if ($pass.Text.Length -lt 8 -or $pass.Text.Length -gt 63) { $note.Text = '密碼長度要 8 到 63 個字。'; return }
  $form.DialogResult = 'OK'
})
$form.AcceptButton = $ok
$form.Controls.AddRange(@($l1,$name,$l2,$pass,$note,$ok))
$form.Add_Shown({ $form.Activate(); $name.Focus() })
if ($form.ShowDialog() -eq 'OK') {
  $q = { param($s) $s.Replace('\','\\').Replace('"','\"') }
  $text = "// Wi-Fi 設定。這個檔案請不要傳給別人，也不要上傳到 GitHub。`r`n#define WIFI_SSID     `"$(& $q $name.Text)`"`r`n#define WIFI_PASSWORD `"$(& $q $pass.Text)`"`r`n"
  [IO.File]::WriteAllText($file, $text, (New-Object Text.UTF8Encoding $false))
  'saved'
} else { 'cancelled' }
