@echo off
cd /d "%~dp0"
where py >nul 2>nul || (echo Python is missing. Install it from python.org, then run this file again. & pause & exit /b 1)
echo Step 1 of 2: checking the price library...
py -m pip install --disable-pip-version-check "israeli-prices==0.3.1"
echo.
echo Step 2 of 2: downloading prices. Keep this window open.
py update_prices.py
pause
