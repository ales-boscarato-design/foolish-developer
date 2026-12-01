import * as migration_20260519_103000_add_stencil_column from './20260519_103000_add_stencil_column';
import * as migration_20260619_090000_add_kit_section from './20260619_090000_add_kit_section';
import * as migration_20260619_110000_add_reseller_qty_presets from './20260619_110000_add_reseller_qty_presets';
import * as migration_20260619_150000_localize_reseller_description from './20260619_150000_localize_reseller_description';
import * as migration_20260619_200000_create_announcements from './20260619_200000_create_announcements';
import * as migration_20260620_100000_add_announcement_locales from './20260620_100000_add_announcement_locales';
import * as migration_20260620_110000_add_announcement_de from './20260620_110000_add_announcement_de';
import * as migration_20260620_120000_add_pro_member_phone from './20260620_120000_add_pro_member_phone';
import * as migration_20260715_150000_add_subscription_collections from './20260715_150000_add_subscription_collections';
import * as migration_20260618_100000_add_reseller_description from './20260618_100000_add_reseller_description';
import * as migration_20260519_213245_add_feature_highlights_usageSteps_whatsInTheBox from './20260519_213245_add_feature_highlights_usageSteps_whatsInTheBox';
import * as migration_20260530_085019_add_customers_and_orders from './20260530_085019_add_customers_and_orders';
import * as migration_20260530_120000_fix_orders_columns from './20260530_120000_fix_orders_columns';
import * as migration_20260530_130000_add_products_components from './20260530_130000_add_products_components';
import * as migration_20260530_180000_add_pro_members_promo_codes from './20260530_180000_add_pro_members_promo_codes';
import * as migration_20260531_120000_add_order_customer_page from './20260531_120000_add_order_customer_page';
import * as migration_20260601_100000_localize_products from './20260601_100000_localize_products';
import * as migration_20260601_120000_fix_localization_schema from './20260601_120000_fix_localization_schema';
import * as migration_20260601_140000_add_missing_array_locales from './20260601_140000_add_missing_array_locales';
import * as migration_20260601_160000_align_locales_to_payload_schema from './20260601_160000_align_locales_to_payload_schema';
import * as migration_20260601_200000_add_product_packs from './20260601_200000_add_product_packs';
import * as migration_20260601_210000_add_variant_description from './20260601_210000_add_variant_description';
import * as migration_20260601_220000_localize_variant_pack_fields from './20260601_220000_localize_variant_pack_fields';
import * as migration_20260602_100000_add_variant_image from './20260602_100000_add_variant_image';
import * as migration_20260605_120000_fix_orders_array_column_names from './20260605_120000_fix_orders_array_column_names';
import * as migration_20260605_130000_fix_customers_tags from './20260605_130000_fix_customers_tags';
import * as migration_20260607_120000_add_billing_fields_to_orders from './20260607_120000_add_billing_fields_to_orders';
import * as migration_20260610_140000_add_customer_files from './20260610_140000_add_customer_files';
import * as migration_20260610_160000_add_push_sequences from './20260610_160000_add_push_sequences';
import * as migration_20260611_100000_add_offer_config from './20260611_100000_add_offer_config';
import * as migration_20260614_140000_add_customer_phone_and_promo_fields from './20260614_140000_add_customer_phone_and_promo_fields';
import * as migration_20260615_120000_uppercase_promo_codes from './20260615_120000_uppercase_promo_codes';
import * as migration_20260617_100000_add_reseller_fields from './20260617_100000_add_reseller_fields';
import * as migration_20260716_120000_add_printful_fields from './20260716_120000_add_printful_fields';
import * as migration_20260728_140000_add_users_api_key from './20260728_140000_add_users_api_key';
import * as migration_20260728_160000_fix_users_api_key_column_name from './20260728_160000_fix_users_api_key_column_name';
import * as migration_20260805_100000_add_products_seo_fields from './20260805_100000_add_products_seo_fields';
import * as migration_20260824_100000_add_order_payment_fields from './20260824_100000_add_order_payment_fields';
import * as migration_20260912_120000_add_affiliate_attribution from './20260912_120000_add_affiliate_attribution';
import * as migration_20261027_120000_add_tiered_promo_fields from './20261027_120000_add_tiered_promo_fields';
import * as migration_20261027_180000_add_order_promo_fields from './20261027_180000_add_order_promo_fields';
import * as migration_20261030_160000_backfill_customer_file_media from './20261030_160000_backfill_customer_file_media';
import * as migration_20261030_150000_add_media_visibility from './20261030_150000_add_media_visibility';
import * as migration_20261109_100000_add_order_stripe_session_id from './20261109_100000_add_order_stripe_session_id';
import * as migration_20261111_100000_add_order_recipient_fields from './20261111_100000_add_order_recipient_fields';
import * as migration_20261117_153805_payload_3_90_security_fields from './20261117_153805_payload_3_90_security_fields';
import * as migration_20261120_100000_add_order_refund_fields from './20261120_100000_add_order_refund_fields';
import * as migration_20261120_120000_add_refund_ordering_fields from './20261120_120000_add_refund_ordering_fields';
import * as migration_20261121_100000_add_product_unlisted from './20261121_100000_add_product_unlisted';
import * as migration_20261201_120000_add_order_production_eta_snapshot from './20261201_120000_add_order_production_eta_snapshot';

export const migrations = [
  {
    up: migration_20260519_103000_add_stencil_column.up,
    down: migration_20260519_103000_add_stencil_column.down,
    name: '20260519_103000_add_stencil_column',
  },
  {
    up: migration_20260519_213245_add_feature_highlights_usageSteps_whatsInTheBox.up,
    down: migration_20260519_213245_add_feature_highlights_usageSteps_whatsInTheBox.down,
    name: '20260519_213245_add_feature_highlights_usageSteps_whatsInTheBox',
  },
  {
    up: migration_20260530_085019_add_customers_and_orders.up,
    down: migration_20260530_085019_add_customers_and_orders.down,
    name: '20260530_085019_add_customers_and_orders',
  },
  {
    up: migration_20260530_120000_fix_orders_columns.up,
    down: migration_20260530_120000_fix_orders_columns.down,
    name: '20260530_120000_fix_orders_columns',
  },
  {
    up: migration_20260530_130000_add_products_components.up,
    down: migration_20260530_130000_add_products_components.down,
    name: '20260530_130000_add_products_components',
  },
  {
    up: migration_20260530_180000_add_pro_members_promo_codes.up,
    down: migration_20260530_180000_add_pro_members_promo_codes.down,
    name: '20260530_180000_add_pro_members_promo_codes',
  },
  {
    up: migration_20260531_120000_add_order_customer_page.up,
    down: migration_20260531_120000_add_order_customer_page.down,
    name: '20260531_120000_add_order_customer_page',
  },
  {
    up: migration_20260601_100000_localize_products.up,
    down: migration_20260601_100000_localize_products.down,
    name: '20260601_100000_localize_products',
  },
  {
    up: migration_20260601_120000_fix_localization_schema.up,
    down: migration_20260601_120000_fix_localization_schema.down,
    name: '20260601_120000_fix_localization_schema',
  },
  {
    up: migration_20260601_140000_add_missing_array_locales.up,
    down: migration_20260601_140000_add_missing_array_locales.down,
    name: '20260601_140000_add_missing_array_locales',
  },
  {
    up: migration_20260601_160000_align_locales_to_payload_schema.up,
    down: migration_20260601_160000_align_locales_to_payload_schema.down,
    name: '20260601_160000_align_locales_to_payload_schema',
  },
  {
    up: migration_20260601_200000_add_product_packs.up,
    down: migration_20260601_200000_add_product_packs.down,
    name: '20260601_200000_add_product_packs',
  },
  {
    up: migration_20260601_210000_add_variant_description.up,
    down: migration_20260601_210000_add_variant_description.down,
    name: '20260601_210000_add_variant_description',
  },
  {
    up: migration_20260601_220000_localize_variant_pack_fields.up,
    down: migration_20260601_220000_localize_variant_pack_fields.down,
    name: '20260601_220000_localize_variant_pack_fields',
  },
  {
    up: migration_20260602_100000_add_variant_image.up,
    down: migration_20260602_100000_add_variant_image.down,
    name: '20260602_100000_add_variant_image',
  },
  {
    up: migration_20260605_120000_fix_orders_array_column_names.up,
    down: migration_20260605_120000_fix_orders_array_column_names.down,
    name: '20260605_120000_fix_orders_array_column_names',
  },
  {
    up: migration_20260605_130000_fix_customers_tags.up,
    down: migration_20260605_130000_fix_customers_tags.down,
    name: '20260605_130000_fix_customers_tags',
  },
  {
    up: migration_20260607_120000_add_billing_fields_to_orders.up,
    down: migration_20260607_120000_add_billing_fields_to_orders.down,
    name: '20260607_120000_add_billing_fields_to_orders',
  },
  {
    up: migration_20260610_140000_add_customer_files.up,
    down: migration_20260610_140000_add_customer_files.down,
    name: '20260610_140000_add_customer_files',
  },
  {
    up: migration_20260610_160000_add_push_sequences.up,
    down: migration_20260610_160000_add_push_sequences.down,
    name: '20260610_160000_add_push_sequences',
  },
  {
    up: migration_20260611_100000_add_offer_config.up,
    down: migration_20260611_100000_add_offer_config.down,
    name: '20260611_100000_add_offer_config',
  },
  {
    up: migration_20260614_140000_add_customer_phone_and_promo_fields.up,
    down: migration_20260614_140000_add_customer_phone_and_promo_fields.down,
    name: '20260614_140000_add_customer_phone_and_promo_fields',
  },
  {
    up: migration_20260615_120000_uppercase_promo_codes.up,
    down: migration_20260615_120000_uppercase_promo_codes.down,
    name: '20260615_120000_uppercase_promo_codes',
  },
  {
    up: migration_20260617_100000_add_reseller_fields.up,
    down: migration_20260617_100000_add_reseller_fields.down,
    name: '20260617_100000_add_reseller_fields',
  },
  {
    up: migration_20260618_100000_add_reseller_description.up,
    down: migration_20260618_100000_add_reseller_description.down,
    name: '20260618_100000_add_reseller_description',
  },
  {
    up: migration_20260619_090000_add_kit_section.up,
    down: migration_20260619_090000_add_kit_section.down,
    name: '20260619_090000_add_kit_section',
  },
  {
    up: migration_20260619_110000_add_reseller_qty_presets.up,
    down: migration_20260619_110000_add_reseller_qty_presets.down,
    name: '20260619_110000_add_reseller_qty_presets',
  },
  {
    up: migration_20260619_150000_localize_reseller_description.up,
    down: migration_20260619_150000_localize_reseller_description.down,
    name: '20260619_150000_localize_reseller_description',
  },
  {
    up: migration_20260619_200000_create_announcements.up,
    down: migration_20260619_200000_create_announcements.down,
    name: '20260619_200000_create_announcements',
  },
  {
    up: migration_20260620_100000_add_announcement_locales.up,
    down: migration_20260620_100000_add_announcement_locales.down,
    name: '20260620_100000_add_announcement_locales',
  },
  {
    up: migration_20260620_110000_add_announcement_de.up,
    down: migration_20260620_110000_add_announcement_de.down,
    name: '20260620_110000_add_announcement_de',
  },
  {
    up: migration_20260620_120000_add_pro_member_phone.up,
    down: migration_20260620_120000_add_pro_member_phone.down,
    name: '20260620_120000_add_pro_member_phone',
  },
  {
    up: migration_20260715_150000_add_subscription_collections.up,
    down: migration_20260715_150000_add_subscription_collections.down,
    name: '20260715_150000_add_subscription_collections',
  },
  {
    up: migration_20260716_120000_add_printful_fields.up,
    down: migration_20260716_120000_add_printful_fields.down,
    name: '20260716_120000_add_printful_fields',
  },
  {
    up: migration_20260728_140000_add_users_api_key.up,
    down: migration_20260728_140000_add_users_api_key.down,
    name: '20260728_140000_add_users_api_key',
  },
  {
    up: migration_20260728_160000_fix_users_api_key_column_name.up,
    down: migration_20260728_160000_fix_users_api_key_column_name.down,
    name: '20260728_160000_fix_users_api_key_column_name',
  },
  {
    up: migration_20260805_100000_add_products_seo_fields.up,
    down: migration_20260805_100000_add_products_seo_fields.down,
    name: '20260805_100000_add_products_seo_fields',
  },
  {
    up: migration_20260824_100000_add_order_payment_fields.up,
    down: migration_20260824_100000_add_order_payment_fields.down,
    name: '20260824_100000_add_order_payment_fields',
  },
  {
    up: migration_20260912_120000_add_affiliate_attribution.up,
    down: migration_20260912_120000_add_affiliate_attribution.down,
    name: '20260912_120000_add_affiliate_attribution',
  },
  {
    up: migration_20261027_120000_add_tiered_promo_fields.up,
    down: migration_20261027_120000_add_tiered_promo_fields.down,
    name: '20261027_120000_add_tiered_promo_fields',
  },
  {
    up: migration_20261027_180000_add_order_promo_fields.up,
    down: migration_20261027_180000_add_order_promo_fields.down,
    name: '20261027_180000_add_order_promo_fields',
  },
  {
    up: migration_20261030_150000_add_media_visibility.up,
    down: migration_20261030_150000_add_media_visibility.down,
    name: '20261030_150000_add_media_visibility',
  },
  {
    up: migration_20261030_160000_backfill_customer_file_media.up,
    down: migration_20261030_160000_backfill_customer_file_media.down,
    name: '20261030_160000_backfill_customer_file_media',
  },
  {
    up: migration_20261109_100000_add_order_stripe_session_id.up,
    down: migration_20261109_100000_add_order_stripe_session_id.down,
    name: '20261109_100000_add_order_stripe_session_id',
  },
  {
    up: migration_20261111_100000_add_order_recipient_fields.up,
    down: migration_20261111_100000_add_order_recipient_fields.down,
    name: '20261111_100000_add_order_recipient_fields',
  },
  {
    up: migration_20261117_153805_payload_3_90_security_fields.up,
    down: migration_20261117_153805_payload_3_90_security_fields.down,
    name: '20261117_153805_payload_3_90_security_fields',
  },
  {
    up: migration_20261120_100000_add_order_refund_fields.up,
    down: migration_20261120_100000_add_order_refund_fields.down,
    name: '20261120_100000_add_order_refund_fields',
  },
  {
    up: migration_20261120_120000_add_refund_ordering_fields.up,
    down: migration_20261120_120000_add_refund_ordering_fields.down,
    name: '20261120_120000_add_refund_ordering_fields',
  },
  {
    up: migration_20261121_100000_add_product_unlisted.up,
    down: migration_20261121_100000_add_product_unlisted.down,
    name: '20261121_100000_add_product_unlisted',
  },
  {
    up: migration_20261201_120000_add_order_production_eta_snapshot.up,
    down: migration_20261201_120000_add_order_production_eta_snapshot.down,
    name: '20261201_120000_add_order_production_eta_snapshot',
  },
];
