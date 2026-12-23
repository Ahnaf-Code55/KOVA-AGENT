param([Parameter(Mandatory = $true)][string]$StatePath)

# Controlled Windows fixture for DeskDive recipe tests.
# A small WinForms window with one multiline TextBox writes its current text to
# $StatePath every 200 ms so the test can verify what desktop automation typed.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:statePath = $StatePath
$form = New-Object System.Windows.Forms.Form
$form.Text = "KOVA DeskDive Fixture"
$form.Width = 760
$form.Height = 430
$form.StartPosition = "CenterScreen"
$form.TopMost = $true

$box = New-Object System.Windows.Forms.TextBox
$box.Multiline = $true
$box.Dock = "Fill"
$box.Font = New-Object System.Drawing.Font("Consolas", 14)
$box.Text = "Status: PENDING`r`n"
$script:box = $box
$form.Controls.Add($box)

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 200
$timer.Add_Tick({
    try {
        [System.IO.File]::WriteAllText($script:statePath, $script:box.Text)
    } catch {
    }
})
$timer.Start()

$form.Add_Shown({
    $form.Activate()
    $script:box.Focus()
    $script:box.SelectionStart = $script:box.Text.Length
})

[System.Windows.Forms.Application]::Run($form)
