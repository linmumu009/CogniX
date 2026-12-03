param([Parameter(Mandatory=$true)][long]$WindowHandle)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
# Query only the disposable CogniX window supplied by the Electron test.
$window = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new($WindowHandle))
$expected = [Windows.Automation.PropertyCondition]::new(
  [Windows.Automation.AutomationElement]::NameProperty, 'COGNIX-OK-1')
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
  $reply = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $expected)
  if ($null -ne $reply) { Write-Output 'Windows UI Automation exposed the reply text.'; exit 0 }
  Start-Sleep -Milliseconds 200
} while ([DateTime]::UtcNow -lt $deadline)
throw 'The reply text was unavailable through Windows UI Automation.'
