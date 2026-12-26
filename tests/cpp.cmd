@echo off
call "C:\Program Files\Microsoft Visual Studio\2022\Community\Common7\Tools\VsDevCmd.bat" -arch=x64 >nul
cl /nologo /std:c++17 /EHsc /I..\livekit-client-cpp\include /I..\livekit-client-cpp\out\build\consumer-smoke\_deps\nlohmann_json-src\single_include tests\cpp.cpp /Fo.tmp\cpp.obj /Fe.tmp\cpp.exe
if errorlevel 1 exit /b 1
.tmp\cpp.exe
