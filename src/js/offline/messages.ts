/*
 * This file is part of Betaflight.
 *
 * Betaflight is free software. You can redistribute this software
 * and/or modify this software under the terms of the GNU General
 * Public License as published by the Free Software Foundation,
 * either version 3 of the License, or (at your option) any later
 * version.
 *
 * Betaflight is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 *
 * See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public
 * License along with this software.
 *
 * If not, see <http://www.gnu.org/licenses/>.
 */

import { i18n } from "../localization";

/**
 * Message with $1, $2… arguments. Vue already escapes what it displays: escaping here too would show
 * dates such as 25/10/2026 as HTML entities.
 */
export function offlineMessage(key: string, args: unknown[] = []): string {
    const parameters: Record<string, unknown> = { interpolation: { escapeValue: false } };
    args.forEach((value, index) => {
        parameters[String(index + 1)] = value;
    });
    return i18n.getMessage(key, parameters);
}
