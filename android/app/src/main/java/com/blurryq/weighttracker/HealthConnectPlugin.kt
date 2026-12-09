package com.blurryq.weighttracker

import android.content.pm.ApplicationInfo
import androidx.activity.result.ActivityResult
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.MealType
import androidx.health.connect.client.records.NutritionRecord
import androidx.health.connect.client.records.metadata.DataOrigin
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.Period
import java.time.ZoneId

/**
 * Minimal Health Connect bridge: read-only access to nutrition — daily calorie + macro totals,
 * and a per-meal breakdown of what MyFitnessPal wrote (whatever calorie-tracking app you use
 * writes those into Health Connect).
 *
 * Deliberately not a general-purpose plugin — one permission (READ_NUTRITION), a few queries.
 * The JS side is src/data/healthConnect.ts.
 */
@CapacitorPlugin(name = "HealthConnect")
class HealthConnectPlugin : Plugin() {

    companion object {
        /** Only MyFitnessPal's records feed the per-meal breakdown (other apps may also write
         * NutritionRecords, with their own idea of meals). */
        const val MFP_PACKAGE = "com.myfitnesspal.android"
        private const val DUMP_LIMIT = 50
    }

    private val permissions = setOf(HealthPermission.getReadPermission(NutritionRecord::class))
    private val scope = CoroutineScope(Dispatchers.IO)

    private fun clientOrNull(): HealthConnectClient? =
        if (HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE) {
            HealthConnectClient.getOrCreate(context)
        } else {
            null
        }

    @PluginMethod
    fun isAvailable(call: PluginCall) {
        val available = HealthConnectClient.getSdkStatus(context) == HealthConnectClient.SDK_AVAILABLE
        call.resolve(JSObject().put("available", available))
    }

    @PluginMethod
    fun hasPermission(call: PluginCall) {
        val client = clientOrNull()
        if (client == null) {
            call.resolve(JSObject().put("granted", false))
            return
        }
        scope.launch {
            val granted = try {
                client.permissionController.getGrantedPermissions().containsAll(permissions)
            } catch (e: Exception) {
                false
            }
            call.resolve(JSObject().put("granted", granted))
        }
    }

    @PluginMethod
    fun requestPermission(call: PluginCall) {
        if (clientOrNull() == null) {
            call.resolve(JSObject().put("granted", false))
            return
        }
        val intent = PermissionController
            .createRequestPermissionResultContract()
            .createIntent(context, permissions)
        startActivityForResult(call, intent, "permissionCallback")
    }

    @ActivityCallback
    private fun permissionCallback(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val granted = PermissionController
            .createRequestPermissionResultContract()
            .parseResult(result.resultCode, result.data)
        call.resolve(JSObject().put("granted", granted.containsAll(permissions)))
    }

    /** Parses the shared `{ startDate, endDate }` (ISO dates, inclusive) arguments into a local-time
     * range filter, or rejects the call and returns null. */
    private fun rangeOrReject(call: PluginCall): TimeRangeFilter? {
        val startDate = call.getString("startDate")
        val endDate = call.getString("endDate")
        if (startDate == null || endDate == null) {
            call.reject("startDate and endDate are required")
            return null
        }
        return try {
            TimeRangeFilter.between(
                LocalDate.parse(startDate).atStartOfDay(),
                LocalDate.parse(endDate).plusDays(1).atStartOfDay(),
            )
        } catch (e: Exception) {
            call.reject("invalid startDate/endDate: ${e.message}", e)
            null
        }
    }

    /** Grams rounded to 0.1, or JSONObject.NULL when absent (null = unknown, never 0). */
    private fun grams1dp(g: Double?): Any = g?.let { Math.round(it * 10) / 10.0 } ?: org.json.JSONObject.NULL

    /** Every NutritionRecord in the range, following pageToken until exhausted. */
    private suspend fun readAllNutrition(
        client: HealthConnectClient,
        range: TimeRangeFilter,
        origins: Set<DataOrigin> = emptySet(),
        limit: Int = Int.MAX_VALUE,
    ): List<NutritionRecord> {
        val out = mutableListOf<NutritionRecord>()
        var pageToken: String? = null
        do {
            val response = client.readRecords(
                ReadRecordsRequest(
                    recordType = NutritionRecord::class,
                    timeRangeFilter = range,
                    dataOriginFilter = origins,
                    pageToken = pageToken,
                ),
            )
            out.addAll(response.records)
            pageToken = response.pageToken
        } while (pageToken != null && out.size < limit)
        return if (out.size > limit) out.subList(0, limit) else out
    }

    /**
     * `readDailyCalories({ startDate, endDate })` — ISO dates, inclusive. Resolves
     * `{ days: [{ date: "YYYY-MM-DD", kcal: number, carbsG, proteinG, fatG }] }`, one entry per
     * day that had any energy recorded. Macros are grams rounded to 0.1, or null when no record
     * that day carried that nutrient. Days with no energy are omitted.
     */
    @PluginMethod
    fun readDailyCalories(call: PluginCall) {
        val client = clientOrNull()
        if (client == null) {
            call.resolve(JSObject().put("days", JSArray()))
            return
        }
        val range = rangeOrReject(call) ?: return
        scope.launch {
            try {
                val request = AggregateGroupByPeriodRequest(
                    metrics = setOf(
                        NutritionRecord.ENERGY_TOTAL,
                        NutritionRecord.TOTAL_CARBOHYDRATE_TOTAL,
                        NutritionRecord.PROTEIN_TOTAL,
                        NutritionRecord.TOTAL_FAT_TOTAL,
                    ),
                    timeRangeFilter = range,
                    timeRangeSlicer = Period.ofDays(1),
                )
                val days = JSArray()
                for (group in client.aggregateGroupByPeriod(request)) {
                    val kcal = group.result[NutritionRecord.ENERGY_TOTAL]?.inKilocalories ?: continue
                    days.put(
                        JSObject()
                            .put("date", group.startTime.toLocalDate().toString())
                            .put("kcal", Math.round(kcal))
                            .put("carbsG", grams1dp(group.result[NutritionRecord.TOTAL_CARBOHYDRATE_TOTAL]?.inGrams))
                            .put("proteinG", grams1dp(group.result[NutritionRecord.PROTEIN_TOTAL]?.inGrams))
                            .put("fatG", grams1dp(group.result[NutritionRecord.TOTAL_FAT_TOTAL]?.inGrams)),
                    )
                }
                call.resolve(JSObject().put("days", days))
            } catch (e: Exception) {
                call.reject("Health Connect read failed: ${e.message}", e)
            }
        }
    }

    private fun mealName(mealType: Int): String = when (mealType) {
        MealType.MEAL_TYPE_BREAKFAST -> "breakfast"
        MealType.MEAL_TYPE_LUNCH -> "lunch"
        MealType.MEAL_TYPE_DINNER -> "dinner"
        else -> "snack" // MEAL_TYPE_SNACK, MEAL_TYPE_UNKNOWN
    }

    private fun localDateOf(record: NutritionRecord): LocalDate {
        val zone: ZoneId = record.startZoneOffset ?: ZoneId.systemDefault()
        return record.startTime.atZone(zone).toLocalDate()
    }

    /**
     * `readMealNutrition({ startDate, endDate })` — ISO dates, inclusive. Resolves
     * `{ meals: [{ date, meal, kcal, carbsG, proteinG, fatG }] }`: raw sums of MyFitnessPal's
     * records per local date and meal (breakfast/lunch/dinner/snack), only for the meals that had
     * records. A nutrient missing from a record counts as 0. Rounding and zero-filling the
     * missing meals happen on the JS side (src/lib/nutrition.ts).
     */
    @PluginMethod
    fun readMealNutrition(call: PluginCall) {
        val client = clientOrNull()
        if (client == null) {
            call.resolve(JSObject().put("meals", JSArray()))
            return
        }
        val range = rangeOrReject(call) ?: return
        scope.launch {
            try {
                val records = readAllNutrition(client, range, origins = setOf(DataOrigin(MFP_PACKAGE)))
                // [kcal, carbs, protein, fat] per (date, meal)
                val sums = sortedMapOf<String, DoubleArray>()
                for (r in records) {
                    // Belt and braces: the origin filter should already guarantee this.
                    if (r.metadata.dataOrigin.packageName != MFP_PACKAGE) continue
                    val key = "${localDateOf(r)}|${mealName(r.mealType)}"
                    val acc = sums.getOrPut(key) { DoubleArray(4) }
                    acc[0] += r.energy?.inKilocalories ?: 0.0
                    acc[1] += r.totalCarbohydrate?.inGrams ?: 0.0
                    acc[2] += r.protein?.inGrams ?: 0.0
                    acc[3] += r.totalFat?.inGrams ?: 0.0
                }
                val meals = JSArray()
                for ((key, acc) in sums) {
                    val (date, meal) = key.split("|")
                    meals.put(
                        JSObject()
                            .put("date", date)
                            .put("meal", meal)
                            .put("kcal", acc[0])
                            .put("carbsG", acc[1])
                            .put("proteinG", acc[2])
                            .put("fatG", acc[3]),
                    )
                }
                call.resolve(JSObject().put("meals", meals))
            } catch (e: Exception) {
                call.reject("Health Connect read failed: ${e.message}", e)
            }
        }
    }

    /**
     * Debug builds only. `dumpNutritionSample({ startDate, endDate })` resolves
     * `{ records: [...] }` with up to 50 raw NutritionRecords from any app — origin package,
     * mealType, start time/offset, energy and the three macros — to check on a device what
     * MyFitnessPal actually writes. Rejects in release builds.
     */
    @PluginMethod
    fun dumpNutritionSample(call: PluginCall) {
        if ((context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            call.reject("dumpNutritionSample is only available in debug builds")
            return
        }
        val client = clientOrNull()
        if (client == null) {
            call.reject("Health Connect not available")
            return
        }
        val range = rangeOrReject(call) ?: return
        scope.launch {
            try {
                val out = JSArray()
                for (r in readAllNutrition(client, range, limit = DUMP_LIMIT)) {
                    out.put(
                        JSObject()
                            .put("origin", r.metadata.dataOrigin.packageName)
                            .put("mealType", r.mealType)
                            .put("meal", mealName(r.mealType))
                            .put("name", r.name ?: org.json.JSONObject.NULL)
                            .put("startTime", r.startTime.toString())
                            .put("startZoneOffset", r.startZoneOffset?.toString() ?: org.json.JSONObject.NULL)
                            .put("localDate", localDateOf(r).toString())
                            .put("kcal", r.energy?.inKilocalories ?: org.json.JSONObject.NULL)
                            .put("carbsG", r.totalCarbohydrate?.inGrams ?: org.json.JSONObject.NULL)
                            .put("proteinG", r.protein?.inGrams ?: org.json.JSONObject.NULL)
                            .put("fatG", r.totalFat?.inGrams ?: org.json.JSONObject.NULL),
                    )
                }
                call.resolve(JSObject().put("records", out))
            } catch (e: Exception) {
                call.reject("Health Connect read failed: ${e.message}", e)
            }
        }
    }
}
