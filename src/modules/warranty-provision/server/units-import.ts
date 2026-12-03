import { withAppClient } from '@/lib/read-model/db';
import { fyLabel, fyStartYear, warrantyEndIso } from '@/modules/warranty-provision/fy';
import {
  isUnitCommitRow,
  parseUnitsWorkbook,
  UNITS_TEMPLATE_HEADERS,
  type UnitParseRow,
} from '@/modules/warranty-provision/units-parse';

export {
  isUnitCommitRow,
  parseUnitsWorkbook,
  UNITS_TEMPLATE_HEADERS,
  type UnitParseRow,
};

const BATCH = 500;

export async function commitUnits(rows: UnitParseRow[]): Promise<{
  upserted: number;
}> {
  return withAppClient(async (client) => {
    let upserted = 0;
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const values: unknown[] = [];
      const placeholders: string[] = [];
      let p = 1;
      for (const r of chunk) {
        const end =
          r.warrantyStart != null && r.days != null
            ? warrantyEndIso(r.warrantyStart, r.days)
            : null;
        const endFy = end ? fyLabel(fyStartYear(end)) : '';
        const billingYear = r.billingDate ? Number(r.billingDate.slice(0, 4)) : null;
        placeholders.push(
          `($${p++},$${p++}::date,$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++}::date,$${p++}::date,$${p++},$${p++})`
        );
        values.push(
          r.billingDocument,
          r.billingDate,
          billingYear,
          r.material,
          r.serialNumber,
          r.materialGroup,
          r.externalMaterialGroup,
          r.soldToPartyName,
          r.customerSubgroup,
          r.shipToPartyName,
          r.shipToPartyState,
          r.shipToPartyCity,
          r.inventoryNumber,
          r.warrantyStart,
          end,
          r.days,
          endFy
        );
      }
      await client.query(
        `
        INSERT INTO warranty_provision_rows (
          billing_document, billing_date, billing_year, material, serial_number,
          material_group, external_material_group, sold_to_party_name, customer_subgroup,
          ship_to_party_name, ship_to_party_state, ship_to_party_city, inventory_number,
          warranty_start, warranty_end_date, days, warranty_end_fy
        ) VALUES ${placeholders.join(',')}
        ON CONFLICT (billing_document, serial_number)
        WHERE billing_document <> '' AND serial_number <> ''
        DO UPDATE SET
          billing_date = EXCLUDED.billing_date,
          billing_year = EXCLUDED.billing_year,
          material = EXCLUDED.material,
          material_group = EXCLUDED.material_group,
          external_material_group = EXCLUDED.external_material_group,
          sold_to_party_name = EXCLUDED.sold_to_party_name,
          customer_subgroup = EXCLUDED.customer_subgroup,
          ship_to_party_name = EXCLUDED.ship_to_party_name,
          ship_to_party_state = EXCLUDED.ship_to_party_state,
          ship_to_party_city = EXCLUDED.ship_to_party_city,
          inventory_number = EXCLUDED.inventory_number,
          warranty_start = EXCLUDED.warranty_start,
          warranty_end_date = EXCLUDED.warranty_end_date,
          days = EXCLUDED.days,
          warranty_end_fy = EXCLUDED.warranty_end_fy
        `,
        values
      );
      upserted += chunk.length;
    }
    return { upserted };
  });
}
