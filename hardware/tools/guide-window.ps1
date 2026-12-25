Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$file="$env:TEMP\petlingo-status.txt"
$f=New-Object Windows.Forms.Form -Property @{ Text='PetLingo 鏡頭上傳'; ClientSize='520,250'; StartPosition='CenterScreen'; TopMost=$true; FormBorderStyle='FixedDialog'; MaximizeBox=$false }
$l=New-Object Windows.Forms.Label -Property @{ Dock='Fill'; Padding='20,20,20,20'; Font=(New-Object Drawing.Font 'Microsoft JhengHei UI',15) }
$f.Controls.Add($l)
$t=New-Object Windows.Forms.Timer -Property @{ Interval=300 }
$t.Add_Tick({ try { $x=[IO.File]::ReadAllText($file); if($l.Text -ne $x){ $l.Text=$x; [Media.SystemSounds]::Asterisk.Play() } } catch {} })
$t.Start(); [void]$f.ShowDialog()
