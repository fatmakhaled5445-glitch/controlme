; ControlMe Agent installer (Inno Setup).
; Per-user install (no admin needed) into %LocalAppData%\ControlMe.
; Built by GitHub Actions (.github/workflows/release.yml) from the
; self-contained publish output in .\publish.
#define MyAppName "محاميحو للإنتاجية"
#define MyAppVersion "3.5.1"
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
; The agent runs in the background (tray) and auto-starts, so its exe is
; locked when you reinstall — that caused "DeleteFile failed; code 5".
; Ask Windows to close it first; the [Code] section force-closes it too.
CloseApplications=force
RestartApplications=no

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
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "ControlMeAgent"; ValueData: """{app}\{#MyAppExeName}"" --background"; Tasks: startup

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "تشغيل محاميحو للإنتاجية دلوقتي"; Flags: nowait postinstall skipifsilent
; After an update from inside the app: open the new copy by itself.
Filename: "{app}\{#MyAppExeName}"; Flags: nowait skipifnotsilent

[Code]
// Force-close a running agent before install/uninstall. The tray process
// keeps the exe locked, so without this the installer fails to replace it
// ("Access is denied"). taskkill is a no-op if it isn't running.
procedure KillAgent;
var
  rc: Integer;
begin
  Exec(ExpandConstant('{sys}\taskkill.exe'), '/f /im {#MyAppExeName}',
       '', SW_HIDE, ewWaitUntilTerminated, rc);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  KillAgent;
  Sleep(600); // give Windows a moment to release the file lock
  Result := '';
end;

function InitializeUninstall(): Boolean;
begin
  KillAgent;
  Sleep(400);
  Result := True;
end;
