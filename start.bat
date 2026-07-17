@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================
echo   Organiseur - http://localhost:8000
echo   Fermez cette fenetre pour arreter.
echo ============================================
start "" http://localhost:8000
php -S localhost:8000 -t public
