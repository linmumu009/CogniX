[Setup]
AppId=CogniX.Workspace.WindowsInstaller
AppName=CogniX
AppVersion={#AppVersion}
AppPublisher=CogniX
AppPublisherURL=https://github.com/linmumu009/CogniX
AppUpdatesURL=https://github.com/linmumu009/CogniX/releases
DefaultDirName={localappdata}\Programs\CogniX
DefaultGroupName=CogniX
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
UninstallDisplayName=CogniX
UninstallDisplayIcon={app}\CogniX.exe
SetupIconFile={#SetupIcon}
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
CloseApplicationsFilter=*.exe,*.dll
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "chinesesimplified"; MessagesFile: "{#ChineseMessages}"

[Tasks]
; Only offer a checked default on first install. Silent upgrades must leave the
; desktop link alone, even if it was selected last time and later deleted.
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: checkedonce

[Files]
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\CogniX"; Filename: "{app}\CogniX.exe"; WorkingDir: "{app}"; Parameters: "--cognix-start"; AppUserModelID: "CogniX.Workspace"
Name: "{userdesktop}\CogniX"; Filename: "{app}\CogniX.exe"; WorkingDir: "{app}"; Parameters: "--cognix-start"; AppUserModelID: "CogniX.Workspace"; Tasks: desktopicon

[Run]
Filename: "{app}\CogniX.exe"; Description: "{cm:LaunchProgram,CogniX}"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent
