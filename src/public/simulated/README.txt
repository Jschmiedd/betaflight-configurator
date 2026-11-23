Simulated boards: the exact firmware of a board (official Betaflight, same options as the cloud build), compiled
for the browser. Do not edit these files here. License: GPL-3.0, like the firmware.

SPEEDYBEEF405MINI / BTFL_2026.6.2: Betaflight tag 2026.6.2 (e0b7bb0), betaflight/config 3a406c5, options
CLOUD_BUILD USE_ALTITUDE_HOLD USE_BATTERY_CONTINUE USE_CAMERA_CONTROL USE_DASHBOARD USE_DSHOT USE_ESCSERIAL_SIMONK
USE_GPS USE_LED_STRIP USE_OPTICALFLOW USE_OSD_SD USE_PINIO USE_POSITION_HOLD USE_PWM_OUTPUT USE_RANGEFINDER
USE_SERIALRX USE_SERIALRX_CRSF USE_TELEMETRY USE_TELEMETRY_CRSF USE_SERVOS USE_VTX, Emscripten 7.0.1.

SPEEDYBEEF405MINI / BTFL_2025.12.2: Betaflight tag 2025.12.2, betaflight/config e378347, options
CLOUD_BUILD USE_DSHOT USE_SERIALRX USE_SERIALRX_CRSF USE_TELEMETRY USE_TELEMETRY_CRSF USE_GPS USE_GPS_PLUS_CODES
USE_LED_STRIP USE_VTX USE_OSD_SD USE_OSD_HD USE_PINIO USE_ALTITUDE_HOLD, Emscripten 7.0.1.

Complete sources (Betaflight patch per version, build script, options):
https://github.com/Jschmiedd/Firmware-TrueGlide/tree/2d2ae288521a4f2a254037781ef12406df31241c/trueglide/betaflight
Build: trueglide/betaflight/construire.sh <folder> <board line of options.txt> betaflight
