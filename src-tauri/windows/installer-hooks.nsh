; Hook NSIS cho bộ cài VHS DevBox (tauri.installer.conf.json → installerHooks).
;
; "Open with → VHS DevBox" khi chuột phải file: khai MỘT ProgID rồi trỏ
; OpenWithProgids của từng đuôi file tới nó — app hiện trong menu "Open with"
; nhưng KHÔNG giành làm ứng dụng mặc định của đuôi nào (y scripts/install-shortcuts.ps1
; của v1). Tất cả ở HKCU: không cần quyền admin. ProgID riêng của v2 để không đè
; mục "Open with" của bản Electron nếu máy còn cài.

!define DVBX_PROGID "VhsDevBox2.Document"

!macro DVBX_ASSOC EXT
  WriteRegStr HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${DVBX_PROGID}" ""
!macroend

!macro DVBX_UNASSOC EXT
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${DVBX_PROGID}"
!macroend

!macro DVBX_EXTS MACRO
  !insertmacro ${MACRO} "xlsx"
  !insertmacro ${MACRO} "xlsm"
  !insertmacro ${MACRO} "csv"
  !insertmacro ${MACRO} "docx"
  !insertmacro ${MACRO} "doc"
  !insertmacro ${MACRO} "pptx"
  !insertmacro ${MACRO} "md"
  !insertmacro ${MACRO} "markdown"
  !insertmacro ${MACRO} "json"
  !insertmacro ${MACRO} "xml"
  !insertmacro ${MACRO} "html"
  !insertmacro ${MACRO} "htm"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\${DVBX_PROGID}" "" "Tài liệu VHS DevBox"
  WriteRegStr HKCU "Software\Classes\${DVBX_PROGID}" "FriendlyTypeName" "${PRODUCTNAME}"
  WriteRegStr HKCU "Software\Classes\${DVBX_PROGID}\DefaultIcon" "" "$INSTDIR\${MAINBINARYNAME}.exe,0"
  WriteRegStr HKCU "Software\Classes\${DVBX_PROGID}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  !insertmacro DVBX_EXTS DVBX_ASSOC
  ; Báo Explorer làm mới danh sách liên kết file (SHCNE_ASSOCCHANGED).
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Chỉ gỡ đúng giá trị mang tên mình — OpenWithProgids còn giữ lựa chọn của app khác.
  !insertmacro DVBX_EXTS DVBX_UNASSOC
  DeleteRegKey HKCU "Software\Classes\${DVBX_PROGID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
