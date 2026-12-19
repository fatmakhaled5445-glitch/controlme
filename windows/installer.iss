; ControlMe Agent installer (Inno Setup).
; Per-user install (no admin needed) into %LocalAppData%\ControlMe.
; Built by GitHub Actions (.github/workflows/release.yml) from the
; self-contained publish output in .\publish.
#define MyAppName "محاميحو للإنتاجية"
#define MyAppVersion "0.4.4"
#define MyAppExeName "ControlMe.Agent.exe"

[Setup]
AppId={{8F3A2C1E-4B6D-4E9A-9C2F-CONTROLME001}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
DefaultDirName={localappdata}\ControlMe
DefaultGroupName=محاميحو للإنتاجية
PrivilegesRequired=lowest
OutputDir=.\installer-out
OutputBaseFilename=controlme-setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
SetupIconFile=src\ControlMe.Agent\Resources\app.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
DisableProgramGroupPage=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "إنشاء اختصار على سطح المكتب"; GroupDescription: "اختصارات:"
Name: "startup"; Description: "تشغيل محاميحو للإنتاجية مع بدء الويندوز"; GroupDescription: "بدء التشغيل:"

[Files]
; Copy everything the publish step produced (the exe plus any native
; libraries emitted beside it), so nothing the app needs is left behind.
Source: "publish\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\محاميحو للإنتاجية"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\محاميحو للإنتاجية"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "ControlMeAgent"; ValueData: """{app}\{#MyAppExeName}"""; Tasks: startup

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "تشغيل محاميحو للإنتاجية دلوقتي"; Flags: nowait postinstall skipifsilent
