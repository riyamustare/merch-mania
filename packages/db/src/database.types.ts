
export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Database = {
  
  "public": {
          Tables: {
            "account_delivery_settings": {
                  Row: {
                    "allowed_method_ids": (string)[] | null,"cod_allowed": boolean | null,"created_at": string,"default_method_id": string | null,"fee_override_cents": number | null,"free_shipping": boolean,"notes": string,"profile_id": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "allowed_method_ids"?: (string)[] | null,"cod_allowed"?: boolean | null,"created_at"?: string,"default_method_id"?: string | null,"fee_override_cents"?: number | null,"free_shipping"?: boolean,"notes"?: string,"profile_id": string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "allowed_method_ids"?: (string)[] | null,"cod_allowed"?: boolean | null,"created_at"?: string,"default_method_id"?: string | null,"fee_override_cents"?: number | null,"free_shipping"?: boolean,"notes"?: string,"profile_id"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "account_delivery_settings_default_method_id_fkey"
      columns: ["default_method_id"]
isOneToOne: false
      referencedRelation: "delivery_methods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "account_delivery_settings_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"addresses": {
                  Row: {
                    "city": string,"country": string,"created_at": string,"full_name": string,"id": string,"is_default": boolean,"label": string,"lat": number | null,"line1": string,"line2": string | null,"lng": number | null,"phone": string | null,"postal_code": string | null,"profile_id": string,"region": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "city": string,"country": string,"created_at"?: string,"full_name": string,"id"?: string,"is_default"?: boolean,"label"?: string,"lat"?: number | null,"line1": string,"line2"?: string | null,"lng"?: number | null,"phone"?: string | null,"postal_code"?: string | null,"profile_id": string,"region"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "city"?: string,"country"?: string,"created_at"?: string,"full_name"?: string,"id"?: string,"is_default"?: boolean,"label"?: string,"lat"?: number | null,"line1"?: string,"line2"?: string | null,"lng"?: number | null,"phone"?: string | null,"postal_code"?: string | null,"profile_id"?: string,"region"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "addresses_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"audit_log": {
                  Row: {
                    "action": string,"actor_id": string | null,"actor_role": string | null,"after": Json | null,"before": Json | null,"created_at": string,"entity_id": string | null,"entity_type": string,"id": string,"ip": unknown,"request_id": string | null,"user_agent": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "action": string,"actor_id"?: string | null,"actor_role"?: string | null,"after"?: Json | null,"before"?: Json | null,"created_at"?: string,"entity_id"?: string | null,"entity_type": string,"id"?: string,"ip"?: unknown,"request_id"?: string | null,"user_agent"?: string | null
                  }
                  Update: {
                    "action"?: string,"actor_id"?: string | null,"actor_role"?: string | null,"after"?: Json | null,"before"?: Json | null,"created_at"?: string,"entity_id"?: string | null,"entity_type"?: string,"id"?: string,"ip"?: unknown,"request_id"?: string | null,"user_agent"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"auth_settings": {
                  Row: {
                    "created_at": string,"email_enabled": boolean,"email_signup_enabled": boolean,"id": boolean,"phone_enabled": boolean,"phone_signup_enabled": boolean,"require_email_verification": boolean,"require_phone_verification": boolean,"signup_enabled": boolean,"staff_sso_domains": (string)[],"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"email_enabled"?: boolean,"email_signup_enabled"?: boolean,"id"?: boolean,"phone_enabled"?: boolean,"phone_signup_enabled"?: boolean,"require_email_verification"?: boolean,"require_phone_verification"?: boolean,"signup_enabled"?: boolean,"staff_sso_domains"?: (string)[],"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"email_enabled"?: boolean,"email_signup_enabled"?: boolean,"id"?: boolean,"phone_enabled"?: boolean,"phone_signup_enabled"?: boolean,"require_email_verification"?: boolean,"require_phone_verification"?: boolean,"signup_enabled"?: boolean,"staff_sso_domains"?: (string)[],"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"cart_items": {
                  Row: {
                    "cart_id": string,"created_at": string,"qty": number,"updated_at": string,"variant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cart_id": string,"created_at"?: string,"qty": number,"updated_at"?: string,"variant_id": string
                  }
                  Update: {
                    "cart_id"?: string,"created_at"?: string,"qty"?: number,"updated_at"?: string,"variant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "cart_items_cart_id_fkey"
      columns: ["cart_id"]
isOneToOne: false
      referencedRelation: "carts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "cart_items_variant_id_fkey"
      columns: ["variant_id"]
isOneToOne: false
      referencedRelation: "product_variants"
      referencedColumns: ["id"]
    }
                  ]
                },"carts": {
                  Row: {
                    "anonymous_token": string | null,"created_at": string,"currency": string,"id": string,"profile_id": string | null,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "anonymous_token"?: string | null,"created_at"?: string,"currency"?: string,"id"?: string,"profile_id"?: string | null,"updated_at"?: string
                  }
                  Update: {
                    "anonymous_token"?: string | null,"created_at"?: string,"currency"?: string,"id"?: string,"profile_id"?: string | null,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "carts_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"categories": {
                  Row: {
                    "created_at": string,"description": string,"id": string,"is_active": boolean,"name": string,"parent_id": string | null,"slug": string,"sort_order": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"description"?: string,"id"?: string,"is_active"?: boolean,"name": string,"parent_id"?: string | null,"slug": string,"sort_order"?: number,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"description"?: string,"id"?: string,"is_active"?: boolean,"name"?: string,"parent_id"?: string | null,"slug"?: string,"sort_order"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "categories_parent_id_fkey"
      columns: ["parent_id"]
isOneToOne: false
      referencedRelation: "categories"
      referencedColumns: ["id"]
    }
                  ]
                },"content_blocks": {
                  Row: {
                    "body": NonNullable<Json>,"created_at": string,"ends_at": string | null,"id": string,"is_active": boolean,"key": string,"slug": string | null,"sort_order": number,"starts_at": string | null,"title": string,"type": Database["public"]['Enums']["content_block_type"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "body"?: NonNullable<Json>,"created_at"?: string,"ends_at"?: string | null,"id"?: string,"is_active"?: boolean,"key": string,"slug"?: string | null,"sort_order"?: number,"starts_at"?: string | null,"title"?: string,"type": Database["public"]['Enums']["content_block_type"],"updated_at"?: string
                  }
                  Update: {
                    "body"?: NonNullable<Json>,"created_at"?: string,"ends_at"?: string | null,"id"?: string,"is_active"?: boolean,"key"?: string,"slug"?: string | null,"sort_order"?: number,"starts_at"?: string | null,"title"?: string,"type"?: Database["public"]['Enums']["content_block_type"],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"customer_groups": {
                  Row: {
                    "created_at": string,"default_discount_percent": number,"description": string,"id": string,"is_default": boolean,"name": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"default_discount_percent"?: number,"description"?: string,"id"?: string,"is_default"?: boolean,"name": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"default_discount_percent"?: number,"description"?: string,"id"?: string,"is_default"?: boolean,"name"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"customer_internal": {
                  Row: {
                    "created_at": string,"notes": string,"profile_id": string,"tags": (string)[],"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"notes"?: string,"profile_id": string,"tags"?: (string)[],"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "created_at"?: string,"notes"?: string,"profile_id"?: string,"tags"?: (string)[],"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "customer_internal_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: true
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"delivery_method_zones": {
                  Row: {
                    "fee_override_cents": number | null,"is_available": boolean,"method_id": string,"zone_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "fee_override_cents"?: number | null,"is_available"?: boolean,"method_id": string,"zone_id": string
                  }
                  Update: {
                    "fee_override_cents"?: number | null,"is_available"?: boolean,"method_id"?: string,"zone_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "delivery_method_zones_method_id_fkey"
      columns: ["method_id"]
isOneToOne: false
      referencedRelation: "delivery_methods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "delivery_method_zones_zone_id_fkey"
      columns: ["zone_id"]
isOneToOne: false
      referencedRelation: "delivery_zones"
      referencedColumns: ["id"]
    }
                  ]
                },"delivery_methods": {
                  Row: {
                    "base_fee_cents": number,"code": string,"config": NonNullable<Json>,"created_at": string,"description": string,"eta_max_days": number,"eta_min_days": number,"free_over_cents": number | null,"id": string,"is_active": boolean,"name": string,"sort_order": number,"type": Database["public"]['Enums']["delivery_type"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "base_fee_cents"?: number,"code": string,"config"?: NonNullable<Json>,"created_at"?: string,"description"?: string,"eta_max_days"?: number,"eta_min_days"?: number,"free_over_cents"?: number | null,"id"?: string,"is_active"?: boolean,"name": string,"sort_order"?: number,"type": Database["public"]['Enums']["delivery_type"],"updated_at"?: string
                  }
                  Update: {
                    "base_fee_cents"?: number,"code"?: string,"config"?: NonNullable<Json>,"created_at"?: string,"description"?: string,"eta_max_days"?: number,"eta_min_days"?: number,"free_over_cents"?: number | null,"id"?: string,"is_active"?: boolean,"name"?: string,"sort_order"?: number,"type"?: Database["public"]['Enums']["delivery_type"],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"delivery_slots": {
                  Row: {
                    "booked": number,"capacity": number,"created_at": string,"date": string,"end_time": string,"id": string,"method_id": string,"start_time": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "booked"?: number,"capacity": number,"created_at"?: string,"date": string,"end_time": string,"id"?: string,"method_id": string,"start_time": string,"updated_at"?: string
                  }
                  Update: {
                    "booked"?: number,"capacity"?: number,"created_at"?: string,"date"?: string,"end_time"?: string,"id"?: string,"method_id"?: string,"start_time"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "delivery_slots_method_id_fkey"
      columns: ["method_id"]
isOneToOne: false
      referencedRelation: "delivery_methods"
      referencedColumns: ["id"]
    }
                  ]
                },"delivery_zones": {
                  Row: {
                    "countries": (string)[],"created_at": string,"id": string,"is_active": boolean,"name": string,"postal_patterns": (string)[],"regions": (string)[],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "countries"?: (string)[],"created_at"?: string,"id"?: string,"is_active"?: boolean,"name": string,"postal_patterns"?: (string)[],"regions"?: (string)[],"updated_at"?: string
                  }
                  Update: {
                    "countries"?: (string)[],"created_at"?: string,"id"?: string,"is_active"?: boolean,"name"?: string,"postal_patterns"?: (string)[],"regions"?: (string)[],"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"discount_redemptions": {
                  Row: {
                    "amount_cents": number,"created_at": string,"customer_key": string | null,"discount_id": string,"id": string,"order_id": string,"profile_id": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"created_at"?: string,"customer_key"?: string | null,"discount_id": string,"id"?: string,"order_id": string,"profile_id"?: string | null
                  }
                  Update: {
                    "amount_cents"?: number,"created_at"?: string,"customer_key"?: string | null,"discount_id"?: string,"id"?: string,"order_id"?: string,"profile_id"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "discount_redemptions_discount_id_fkey"
      columns: ["discount_id"]
isOneToOne: false
      referencedRelation: "discounts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "discount_redemptions_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "discount_redemptions_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"discounts": {
                  Row: {
                    "code": string | null,"config": NonNullable<Json>,"created_at": string,"eligible_category_ids": (string)[] | null,"eligible_group_ids": (string)[] | null,"eligible_product_ids": (string)[] | null,"ends_at": string | null,"id": string,"is_active": boolean,"min_subtotal_cents": number,"per_customer_limit": number | null,"stackable": boolean,"starts_at": string | null,"title": string,"type": Database["public"]['Enums']["discount_type"],"updated_at": string,"usage_count": number,"usage_limit": number | null,"value": number
                  }
                  ComputedFields: never
                  Insert: {
                    "code"?: string | null,"config"?: NonNullable<Json>,"created_at"?: string,"eligible_category_ids"?: (string)[] | null,"eligible_group_ids"?: (string)[] | null,"eligible_product_ids"?: (string)[] | null,"ends_at"?: string | null,"id"?: string,"is_active"?: boolean,"min_subtotal_cents"?: number,"per_customer_limit"?: number | null,"stackable"?: boolean,"starts_at"?: string | null,"title": string,"type": Database["public"]['Enums']["discount_type"],"updated_at"?: string,"usage_count"?: number,"usage_limit"?: number | null,"value"?: number
                  }
                  Update: {
                    "code"?: string | null,"config"?: NonNullable<Json>,"created_at"?: string,"eligible_category_ids"?: (string)[] | null,"eligible_group_ids"?: (string)[] | null,"eligible_product_ids"?: (string)[] | null,"ends_at"?: string | null,"id"?: string,"is_active"?: boolean,"min_subtotal_cents"?: number,"per_customer_limit"?: number | null,"stackable"?: boolean,"starts_at"?: string | null,"title"?: string,"type"?: Database["public"]['Enums']["discount_type"],"updated_at"?: string,"usage_count"?: number,"usage_limit"?: number | null,"value"?: number
                  }
                  Relationships: [
                    
                  ]
                },"feature_flags": {
                  Row: {
                    "created_at": string,"description": string,"enabled": boolean,"key": string,"rollout": NonNullable<Json>,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"description"?: string,"enabled"?: boolean,"key": string,"rollout"?: NonNullable<Json>,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"description"?: string,"enabled"?: boolean,"key"?: string,"rollout"?: NonNullable<Json>,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"group_delivery_settings": {
                  Row: {
                    "allowed_method_ids": (string)[] | null,"cod_allowed": boolean,"created_at": string,"customer_group_id": string,"default_method_id": string | null,"fee_override_cents": number | null,"free_shipping": boolean,"notes": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "allowed_method_ids"?: (string)[] | null,"cod_allowed"?: boolean,"created_at"?: string,"customer_group_id": string,"default_method_id"?: string | null,"fee_override_cents"?: number | null,"free_shipping"?: boolean,"notes"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "allowed_method_ids"?: (string)[] | null,"cod_allowed"?: boolean,"created_at"?: string,"customer_group_id"?: string,"default_method_id"?: string | null,"fee_override_cents"?: number | null,"free_shipping"?: boolean,"notes"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "group_delivery_settings_customer_group_id_fkey"
      columns: ["customer_group_id"]
isOneToOne: true
      referencedRelation: "customer_groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "group_delivery_settings_default_method_id_fkey"
      columns: ["default_method_id"]
isOneToOne: false
      referencedRelation: "delivery_methods"
      referencedColumns: ["id"]
    }
                  ]
                },"inventory_adjustments": {
                  Row: {
                    "actor_id": string | null,"created_at": string,"delta": number,"id": string,"location_id": string,"reason": string,"reason_code": string,"variant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"created_at"?: string,"delta": number,"id"?: string,"location_id": string,"reason": string,"reason_code"?: string,"variant_id": string
                  }
                  Update: {
                    "actor_id"?: string | null,"created_at"?: string,"delta"?: number,"id"?: string,"location_id"?: string,"reason"?: string,"reason_code"?: string,"variant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "inventory_adjustments_location_id_fkey"
      columns: ["location_id"]
isOneToOne: false
      referencedRelation: "inventory_locations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_adjustments_variant_id_fkey"
      columns: ["variant_id"]
isOneToOne: false
      referencedRelation: "product_variants"
      referencedColumns: ["id"]
    }
                  ]
                },"inventory_levels": {
                  Row: {
                    "location_id": string,"on_hand": number,"reserved": number,"updated_at": string,"variant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "location_id": string,"on_hand"?: number,"reserved"?: number,"updated_at"?: string,"variant_id": string
                  }
                  Update: {
                    "location_id"?: string,"on_hand"?: number,"reserved"?: number,"updated_at"?: string,"variant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "inventory_levels_location_id_fkey"
      columns: ["location_id"]
isOneToOne: false
      referencedRelation: "inventory_locations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_levels_variant_id_fkey"
      columns: ["variant_id"]
isOneToOne: false
      referencedRelation: "product_variants"
      referencedColumns: ["id"]
    }
                  ]
                },"inventory_locations": {
                  Row: {
                    "address": NonNullable<Json>,"code": string,"created_at": string,"id": string,"is_active": boolean,"name": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: NonNullable<Json>,"code": string,"created_at"?: string,"id"?: string,"is_active"?: boolean,"name": string,"updated_at"?: string
                  }
                  Update: {
                    "address"?: NonNullable<Json>,"code"?: string,"created_at"?: string,"id"?: string,"is_active"?: boolean,"name"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"inventory_reservations": {
                  Row: {
                    "cart_id": string | null,"created_at": string,"expires_at": string,"id": string,"location_id": string,"order_id": string | null,"qty": number,"variant_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "cart_id"?: string | null,"created_at"?: string,"expires_at": string,"id"?: string,"location_id": string,"order_id"?: string | null,"qty": number,"variant_id": string
                  }
                  Update: {
                    "cart_id"?: string | null,"created_at"?: string,"expires_at"?: string,"id"?: string,"location_id"?: string,"order_id"?: string | null,"qty"?: number,"variant_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "inventory_reservations_cart_id_fkey"
      columns: ["cart_id"]
isOneToOne: false
      referencedRelation: "carts"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_reservations_location_id_fkey"
      columns: ["location_id"]
isOneToOne: false
      referencedRelation: "inventory_locations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_reservations_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "inventory_reservations_variant_id_fkey"
      columns: ["variant_id"]
isOneToOne: false
      referencedRelation: "product_variants"
      referencedColumns: ["id"]
    }
                  ]
                },"notification_templates": {
                  Row: {
                    "body": string,"channel": Database["public"]['Enums']["notification_channel"],"created_at": string,"is_active": boolean,"key": string,"subject": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "body": string,"channel": Database["public"]['Enums']["notification_channel"],"created_at"?: string,"is_active"?: boolean,"key": string,"subject"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "body"?: string,"channel"?: Database["public"]['Enums']["notification_channel"],"created_at"?: string,"is_active"?: boolean,"key"?: string,"subject"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"order_events": {
                  Row: {
                    "actor_id": string | null,"created_at": string,"id": string,"is_public": boolean,"order_id": string,"payload": NonNullable<Json>,"request_id": string | null,"type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "actor_id"?: string | null,"created_at"?: string,"id"?: string,"is_public"?: boolean,"order_id": string,"payload"?: NonNullable<Json>,"request_id"?: string | null,"type": string
                  }
                  Update: {
                    "actor_id"?: string | null,"created_at"?: string,"id"?: string,"is_public"?: boolean,"order_id"?: string,"payload"?: NonNullable<Json>,"request_id"?: string | null,"type"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_events_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    }
                  ]
                },"order_items": {
                  Row: {
                    "created_at": string,"discount_cents": number,"id": string,"options": NonNullable<Json>,"order_id": string,"product_id": string | null,"qty": number,"refunded_qty": number,"sku": string,"title": string,"unit_price_cents": number,"variant_id": string | null,"variant_title": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"discount_cents"?: number,"id"?: string,"options"?: NonNullable<Json>,"order_id": string,"product_id"?: string | null,"qty": number,"refunded_qty"?: number,"sku": string,"title": string,"unit_price_cents": number,"variant_id"?: string | null,"variant_title"?: string
                  }
                  Update: {
                    "created_at"?: string,"discount_cents"?: number,"id"?: string,"options"?: NonNullable<Json>,"order_id"?: string,"product_id"?: string | null,"qty"?: number,"refunded_qty"?: number,"sku"?: string,"title"?: string,"unit_price_cents"?: number,"variant_id"?: string | null,"variant_title"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "order_items_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_items_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "order_items_variant_id_fkey"
      columns: ["variant_id"]
isOneToOne: false
      referencedRelation: "product_variants"
      referencedColumns: ["id"]
    }
                  ]
                },"orders": {
                  Row: {
                    "access_token": string,"billing_address": Json | null,"cancelled_at": string | null,"checkout_token": string | null,"contact_email": string | null,"contact_phone": string | null,"created_at": string,"currency": string,"customer_note": string | null,"delivery_method_id": string | null,"delivery_method_snapshot": NonNullable<Json>,"delivery_slot_id": string | null,"discount_cents": number,"discount_codes": (string)[],"fulfillment_status": Database["public"]['Enums']["fulfillment_status"],"id": string,"idempotency_key": string,"order_number": number,"payment_provider": string,"payment_status": Database["public"]['Enums']["payment_status"],"pickup_location_id": string | null,"placed_at": string,"profile_id": string | null,"refunded_cents": number,"shipping_address": NonNullable<Json>,"shipping_cents": number,"status": Database["public"]['Enums']["order_status"],"subtotal_cents": number,"tax_cents": number,"total_cents": number,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "access_token"?: string,"billing_address"?: Json | null,"cancelled_at"?: string | null,"checkout_token"?: string | null,"contact_email"?: string | null,"contact_phone"?: string | null,"created_at"?: string,"currency": string,"customer_note"?: string | null,"delivery_method_id"?: string | null,"delivery_method_snapshot"?: NonNullable<Json>,"delivery_slot_id"?: string | null,"discount_cents"?: number,"discount_codes"?: (string)[],"fulfillment_status"?: Database["public"]['Enums']["fulfillment_status"],"id"?: string,"idempotency_key": string,"order_number"?: number,"payment_provider": string,"payment_status"?: Database["public"]['Enums']["payment_status"],"pickup_location_id"?: string | null,"placed_at"?: string,"profile_id"?: string | null,"refunded_cents"?: number,"shipping_address": NonNullable<Json>,"shipping_cents"?: number,"status"?: Database["public"]['Enums']["order_status"],"subtotal_cents": number,"tax_cents"?: number,"total_cents": number,"updated_at"?: string
                  }
                  Update: {
                    "access_token"?: string,"billing_address"?: Json | null,"cancelled_at"?: string | null,"checkout_token"?: string | null,"contact_email"?: string | null,"contact_phone"?: string | null,"created_at"?: string,"currency"?: string,"customer_note"?: string | null,"delivery_method_id"?: string | null,"delivery_method_snapshot"?: NonNullable<Json>,"delivery_slot_id"?: string | null,"discount_cents"?: number,"discount_codes"?: (string)[],"fulfillment_status"?: Database["public"]['Enums']["fulfillment_status"],"id"?: string,"idempotency_key"?: string,"order_number"?: number,"payment_provider"?: string,"payment_status"?: Database["public"]['Enums']["payment_status"],"pickup_location_id"?: string | null,"placed_at"?: string,"profile_id"?: string | null,"refunded_cents"?: number,"shipping_address"?: NonNullable<Json>,"shipping_cents"?: number,"status"?: Database["public"]['Enums']["order_status"],"subtotal_cents"?: number,"tax_cents"?: number,"total_cents"?: number,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "orders_delivery_method_id_fkey"
      columns: ["delivery_method_id"]
isOneToOne: false
      referencedRelation: "delivery_methods"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_delivery_slot_id_fkey"
      columns: ["delivery_slot_id"]
isOneToOne: false
      referencedRelation: "delivery_slots"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_pickup_location_id_fkey"
      columns: ["pickup_location_id"]
isOneToOne: false
      referencedRelation: "pickup_locations"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "orders_profile_id_fkey"
      columns: ["profile_id"]
isOneToOne: false
      referencedRelation: "profiles"
      referencedColumns: ["id"]
    }
                  ]
                },"payments": {
                  Row: {
                    "amount_cents": number,"created_at": string,"currency": string,"id": string,"order_id": string,"provider": string,"provider_ref": string | null,"raw": NonNullable<Json>,"status": Database["public"]['Enums']["payment_record_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"created_at"?: string,"currency": string,"id"?: string,"order_id": string,"provider": string,"provider_ref"?: string | null,"raw"?: NonNullable<Json>,"status"?: Database["public"]['Enums']["payment_record_status"],"updated_at"?: string
                  }
                  Update: {
                    "amount_cents"?: number,"created_at"?: string,"currency"?: string,"id"?: string,"order_id"?: string,"provider"?: string,"provider_ref"?: string | null,"raw"?: NonNullable<Json>,"status"?: Database["public"]['Enums']["payment_record_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "payments_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    }
                  ]
                },"permissions": {
                  Row: {
                    "description": string,"key": string
                  }
                  ComputedFields: never
                  Insert: {
                    "description"?: string,"key": string
                  }
                  Update: {
                    "description"?: string,"key"?: string
                  }
                  Relationships: [
                    
                  ]
                },"pickup_locations": {
                  Row: {
                    "address": NonNullable<Json>,"created_at": string,"hours": NonNullable<Json>,"id": string,"is_active": boolean,"method_id": string | null,"name": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "address"?: NonNullable<Json>,"created_at"?: string,"hours"?: NonNullable<Json>,"id"?: string,"is_active"?: boolean,"method_id"?: string | null,"name": string,"updated_at"?: string
                  }
                  Update: {
                    "address"?: NonNullable<Json>,"created_at"?: string,"hours"?: NonNullable<Json>,"id"?: string,"is_active"?: boolean,"method_id"?: string | null,"name"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "pickup_locations_method_id_fkey"
      columns: ["method_id"]
isOneToOne: false
      referencedRelation: "delivery_methods"
      referencedColumns: ["id"]
    }
                  ]
                },"product_categories": {
                  Row: {
                    "category_id": string,"product_id": string,"sort_order": number
                  }
                  ComputedFields: never
                  Insert: {
                    "category_id": string,"product_id": string,"sort_order"?: number
                  }
                  Update: {
                    "category_id"?: string,"product_id"?: string,"sort_order"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_categories_category_id_fkey"
      columns: ["category_id"]
isOneToOne: false
      referencedRelation: "categories"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "product_categories_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["id"]
    }
                  ]
                },"product_images": {
                  Row: {
                    "alt": string,"created_at": string,"height": number | null,"id": string,"product_id": string,"sort_order": number,"storage_path": string,"updated_at": string,"width": number | null
                  }
                  ComputedFields: never
                  Insert: {
                    "alt"?: string,"created_at"?: string,"height"?: number | null,"id"?: string,"product_id": string,"sort_order"?: number,"storage_path": string,"updated_at"?: string,"width"?: number | null
                  }
                  Update: {
                    "alt"?: string,"created_at"?: string,"height"?: number | null,"id"?: string,"product_id"?: string,"sort_order"?: number,"storage_path"?: string,"updated_at"?: string,"width"?: number | null
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_images_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["id"]
    }
                  ]
                },"product_stock": {
                  Row: {
                    "in_stock": boolean,"product_id": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "in_stock"?: boolean,"product_id": string,"updated_at"?: string
                  }
                  Update: {
                    "in_stock"?: boolean,"product_id"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_stock_product_id_fkey"
      columns: ["product_id"]
isOneToOne: true
      referencedRelation: "products"
      referencedColumns: ["id"]
    }
                  ]
                },"product_variants": {
                  Row: {
                    "compare_at_cents": number | null,"created_at": string,"id": string,"is_active": boolean,"options": NonNullable<Json>,"price_cents": number,"product_id": string,"sku": string,"sort_order": number,"title": string,"updated_at": string,"weight_g": number
                  }
                  ComputedFields: never
                  Insert: {
                    "compare_at_cents"?: number | null,"created_at"?: string,"id"?: string,"is_active"?: boolean,"options"?: NonNullable<Json>,"price_cents": number,"product_id": string,"sku": string,"sort_order"?: number,"title"?: string,"updated_at"?: string,"weight_g"?: number
                  }
                  Update: {
                    "compare_at_cents"?: number | null,"created_at"?: string,"id"?: string,"is_active"?: boolean,"options"?: NonNullable<Json>,"price_cents"?: number,"product_id"?: string,"sku"?: string,"sort_order"?: number,"title"?: string,"updated_at"?: string,"weight_g"?: number
                  }
                  Relationships: [
                    {
      foreignKeyName: "product_variants_product_id_fkey"
      columns: ["product_id"]
isOneToOne: false
      referencedRelation: "products"
      referencedColumns: ["id"]
    }
                  ]
                },"products": {
                  Row: {
                    "brand": string | null,"created_at": string,"description": string,"id": string,"price_max_cents": number | null,"price_min_cents": number | null,"publish_at": string | null,"search_vector": unknown,"seo_description": string | null,"seo_title": string | null,"slug": string,"status": Database["public"]['Enums']["product_status"],"title": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "brand"?: string | null,"created_at"?: string,"description"?: string,"id"?: string,"price_max_cents"?: number | null,"price_min_cents"?: number | null,"publish_at"?: string | null,"search_vector"?: never,"seo_description"?: string | null,"seo_title"?: string | null,"slug": string,"status"?: Database["public"]['Enums']["product_status"],"title": string,"updated_at"?: string
                  }
                  Update: {
                    "brand"?: string | null,"created_at"?: string,"description"?: string,"id"?: string,"price_max_cents"?: number | null,"price_min_cents"?: number | null,"publish_at"?: string | null,"search_vector"?: never,"seo_description"?: string | null,"seo_title"?: string | null,"slug"?: string,"status"?: Database["public"]['Enums']["product_status"],"title"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"profiles": {
                  Row: {
                    "anonymized_at": string | null,"created_at": string,"customer_group_id": string | null,"email": string | null,"email_verified": boolean,"full_name": string,"id": string,"phone": string | null,"phone_verified": boolean,"preferred_delivery_method_id": string | null,"status": Database["public"]['Enums']["profile_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "anonymized_at"?: string | null,"created_at"?: string,"customer_group_id"?: string | null,"email"?: string | null,"email_verified"?: boolean,"full_name"?: string,"id": string,"phone"?: string | null,"phone_verified"?: boolean,"preferred_delivery_method_id"?: string | null,"status"?: Database["public"]['Enums']["profile_status"],"updated_at"?: string
                  }
                  Update: {
                    "anonymized_at"?: string | null,"created_at"?: string,"customer_group_id"?: string | null,"email"?: string | null,"email_verified"?: boolean,"full_name"?: string,"id"?: string,"phone"?: string | null,"phone_verified"?: boolean,"preferred_delivery_method_id"?: string | null,"status"?: Database["public"]['Enums']["profile_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "profiles_customer_group_id_fkey"
      columns: ["customer_group_id"]
isOneToOne: false
      referencedRelation: "customer_groups"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "profiles_preferred_delivery_method_fkey"
      columns: ["preferred_delivery_method_id"]
isOneToOne: false
      referencedRelation: "delivery_methods"
      referencedColumns: ["id"]
    }
                  ]
                },"refunds": {
                  Row: {
                    "amount_cents": number,"created_at": string,"created_by": string | null,"id": string,"idempotency_key": string | null,"items": NonNullable<Json>,"order_id": string,"payment_id": string | null,"provider_ref": string | null,"reason": string,"restock": boolean,"status": Database["public"]['Enums']["refund_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "amount_cents": number,"created_at"?: string,"created_by"?: string | null,"id"?: string,"idempotency_key"?: string | null,"items"?: NonNullable<Json>,"order_id": string,"payment_id"?: string | null,"provider_ref"?: string | null,"reason"?: string,"restock"?: boolean,"status"?: Database["public"]['Enums']["refund_status"],"updated_at"?: string
                  }
                  Update: {
                    "amount_cents"?: number,"created_at"?: string,"created_by"?: string | null,"id"?: string,"idempotency_key"?: string | null,"items"?: NonNullable<Json>,"order_id"?: string,"payment_id"?: string | null,"provider_ref"?: string | null,"reason"?: string,"restock"?: boolean,"status"?: Database["public"]['Enums']["refund_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "refunds_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    },{
      foreignKeyName: "refunds_payment_id_fkey"
      columns: ["payment_id"]
isOneToOne: false
      referencedRelation: "payments"
      referencedColumns: ["id"]
    }
                  ]
                },"returns": {
                  Row: {
                    "created_at": string,"handled_by": string | null,"id": string,"items": NonNullable<Json>,"order_id": string,"reason": string,"resolution": string | null,"restock": boolean,"status": Database["public"]['Enums']["return_status"],"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"handled_by"?: string | null,"id"?: string,"items"?: NonNullable<Json>,"order_id": string,"reason"?: string,"resolution"?: string | null,"restock"?: boolean,"status"?: Database["public"]['Enums']["return_status"],"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"handled_by"?: string | null,"id"?: string,"items"?: NonNullable<Json>,"order_id"?: string,"reason"?: string,"resolution"?: string | null,"restock"?: boolean,"status"?: Database["public"]['Enums']["return_status"],"updated_at"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "returns_order_id_fkey"
      columns: ["order_id"]
isOneToOne: false
      referencedRelation: "orders"
      referencedColumns: ["id"]
    }
                  ]
                },"role_permissions": {
                  Row: {
                    "permission": string,"role_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "permission": string,"role_id": string
                  }
                  Update: {
                    "permission"?: string,"role_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "role_permissions_permission_fkey"
      columns: ["permission"]
isOneToOne: false
      referencedRelation: "permissions"
      referencedColumns: ["key"]
    },{
      foreignKeyName: "role_permissions_role_id_fkey"
      columns: ["role_id"]
isOneToOne: false
      referencedRelation: "staff_roles"
      referencedColumns: ["id"]
    }
                  ]
                },"staff_members": {
                  Row: {
                    "created_at": string,"is_active": boolean,"last_login_at": string | null,"role_id": string,"updated_at": string,"user_id": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"is_active"?: boolean,"last_login_at"?: string | null,"role_id": string,"updated_at"?: string,"user_id": string
                  }
                  Update: {
                    "created_at"?: string,"is_active"?: boolean,"last_login_at"?: string | null,"role_id"?: string,"updated_at"?: string,"user_id"?: string
                  }
                  Relationships: [
                    {
      foreignKeyName: "staff_members_role_id_fkey"
      columns: ["role_id"]
isOneToOne: false
      referencedRelation: "staff_roles"
      referencedColumns: ["id"]
    }
                  ]
                },"staff_roles": {
                  Row: {
                    "created_at": string,"description": string,"id": string,"is_system": boolean,"name": string,"updated_at": string
                  }
                  ComputedFields: never
                  Insert: {
                    "created_at"?: string,"description"?: string,"id"?: string,"is_system"?: boolean,"name": string,"updated_at"?: string
                  }
                  Update: {
                    "created_at"?: string,"description"?: string,"id"?: string,"is_system"?: boolean,"name"?: string,"updated_at"?: string
                  }
                  Relationships: [
                    
                  ]
                },"store_settings": {
                  Row: {
                    "admin_idle_timeout_minutes": number,"card_enabled": boolean,"card_provider": string,"cod_enabled": boolean,"created_at": string,"currency": string,"id": boolean,"low_stock_threshold": number,"maintenance_mode": boolean,"order_number_prefix": string,"reservation_ttl_minutes": number,"store_name": string,"support_email": string | null,"tax_mode": string,"tax_rate_bps": number,"timezone": string,"updated_at": string,"updated_by": string | null
                  }
                  ComputedFields: never
                  Insert: {
                    "admin_idle_timeout_minutes"?: number,"card_enabled"?: boolean,"card_provider"?: string,"cod_enabled"?: boolean,"created_at"?: string,"currency"?: string,"id"?: boolean,"low_stock_threshold"?: number,"maintenance_mode"?: boolean,"order_number_prefix"?: string,"reservation_ttl_minutes"?: number,"store_name"?: string,"support_email"?: string | null,"tax_mode"?: string,"tax_rate_bps"?: number,"timezone"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Update: {
                    "admin_idle_timeout_minutes"?: number,"card_enabled"?: boolean,"card_provider"?: string,"cod_enabled"?: boolean,"created_at"?: string,"currency"?: string,"id"?: boolean,"low_stock_threshold"?: number,"maintenance_mode"?: boolean,"order_number_prefix"?: string,"reservation_ttl_minutes"?: number,"store_name"?: string,"support_email"?: string | null,"tax_mode"?: string,"tax_rate_bps"?: number,"timezone"?: string,"updated_at"?: string,"updated_by"?: string | null
                  }
                  Relationships: [
                    
                  ]
                },"webhook_events": {
                  Row: {
                    "attempts": number,"error": string | null,"event_id": string,"id": string,"payload": NonNullable<Json>,"processed_at": string | null,"provider": string,"received_at": string,"type": string
                  }
                  ComputedFields: never
                  Insert: {
                    "attempts"?: number,"error"?: string | null,"event_id": string,"id"?: string,"payload": NonNullable<Json>,"processed_at"?: string | null,"provider": string,"received_at"?: string,"type"?: string
                  }
                  Update: {
                    "attempts"?: number,"error"?: string | null,"event_id"?: string,"id"?: string,"payload"?: NonNullable<Json>,"processed_at"?: string | null,"provider"?: string,"received_at"?: string,"type"?: string
                  }
                  Relationships: [
                    
                  ]
                }
          }
          Views: {
            [_ in never]: never
          }
          Functions: {
            "admin_add_order_note":
{ Args: { "p_note": string,"p_order_id": string }; Returns: Json
                           },
"admin_adjust_stock":
{ Args: { "p_location_id": string,"p_mode": string,"p_qty": number,"p_reason": string,"p_reason_code": string,"p_variant_id": string }; Returns: Json
                           },
"admin_apply_account_delivery":
{ Args: { "p_settings": Json,"p_target": Json }; Returns: Json
                           },
"admin_audit_list":
{ Args: { "p_cursor"?: Json,"p_filters"?: Json,"p_limit"?: number }; Returns: Json
                           },
"admin_cancel_order":
{ Args: { "p_order_id": string,"p_reason"?: string }; Returns: Json
                           },
"admin_create_order":
{ Args: { "p_address"?: Json,"p_address_id"?: string,"p_contact"?: Json,"p_customer_note"?: string,"p_delivery_method_id": string,"p_delivery_slot_id"?: string,"p_discount_code"?: string,"p_expected_total_cents"?: number,"p_idempotency_key"?: string,"p_items": Json,"p_payment_provider": string,"p_pickup_location_id"?: string,"p_profile_id"?: string,"p_quote_only"?: boolean }; Returns: Json
                           },
"admin_customer_detail":
{ Args: { "p_profile_id": string }; Returns: Json
                           },
"admin_customers_list":
{ Args: { "p_cursor"?: Json,"p_filters"?: Json,"p_limit"?: number }; Returns: Json
                           },
"admin_dashboard":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"admin_force_logout":
{ Args: { "p_profile_id": string }; Returns: Json
                           },
"admin_inventory_list":
{ Args: { "p_cursor"?: Json,"p_filters"?: Json,"p_limit"?: number }; Returns: Json
                           },
"admin_log_auth_provider_sync":
{ Args: { "p_result": Json }; Returns: undefined
                           },
"admin_order_detail":
{ Args: { "p_order_id": string }; Returns: Json
                           },
"admin_orders_list":
{ Args: { "p_cursor"?: Json,"p_filters"?: Json,"p_limit"?: number }; Returns: Json
                           },
"admin_products_list":
{ Args: { "p_cursor"?: Json,"p_filters"?: Json,"p_limit"?: number }; Returns: Json
                           },
"admin_refund_claim":
{ Args: { "p_refund_id": string,"p_release"?: boolean }; Returns: boolean
                           },
"admin_refund_create":
{ Args: { "p_amount_cents": number,"p_idempotency_key": string,"p_items"?: Json,"p_order_id": string,"p_reason": string,"p_restock"?: boolean }; Returns: Json
                           },
"admin_refund_finalize":
{ Args: { "p_provider_ref"?: string,"p_refund_id": string,"p_status": string }; Returns: Json
                           },
"admin_set_customer_status":
{ Args: { "p_profile_id": string,"p_reason"?: string,"p_status": string }; Returns: Json
                           },
"admin_staff_options":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"admin_update_auth_settings":
{ Args: { "p_confirmation"?: string,"p_email_enabled": boolean,"p_email_signup_enabled": boolean,"p_phone_enabled": boolean,"p_phone_signup_enabled": boolean,"p_require_email_verification": boolean,"p_require_phone_verification": boolean,"p_signup_enabled": boolean }; Returns: {
              "created_at": string,
"email_enabled": boolean,
"email_signup_enabled": boolean,
"id": boolean,
"phone_enabled": boolean,
"phone_signup_enabled": boolean,
"require_email_verification": boolean,
"require_phone_verification": boolean,
"signup_enabled": boolean,
"staff_sso_domains": (string)[],
"updated_at": string,
"updated_by": string | null
            }
                          SetofOptions: {
        from: "*"
        to: "auth_settings"
        isOneToOne: true
        isSetofReturn: false
      } },
"admin_update_order_address":
{ Args: { "p_address": Json,"p_kind": string,"p_order_id": string }; Returns: Json
                           },
"admin_update_order_delivery":
{ Args: { "p_delivery_method_id": string,"p_delivery_slot_id"?: string,"p_order_id": string,"p_pickup_location_id"?: string }; Returns: Json
                           },
"admin_update_order_status":
{ Args: { "p_field": string,"p_order_ids": (string)[],"p_to": string }; Returns: Json
                           },
"admin_update_payment_settings":
{ Args: { "p_card_enabled": boolean,"p_card_provider": string,"p_cod_enabled": boolean }; Returns: Json
                           },
"admin_variant_stock":
{ Args: { "p_variant_id": string }; Returns: Json
                           },
"auth_method_impact":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"cart_update":
{ Args: { "p_cart_token"?: string,"p_mode"?: string,"p_qty": number,"p_variant_id": string }; Returns: Json
                           },
"cart_view":
{ Args: { "p_cart_token"?: string }; Returns: Json
                           },
"catalog_facets":
{ Args: { "p_category_slug": string }; Returns: Json
                           },
"catalog_product":
{ Args: { "p_slug": string }; Returns: Json
                           },
"catalog_products":
{ Args: { "p_brands"?: (string)[],"p_category_slug"?: string,"p_in_stock"?: boolean,"p_limit"?: number,"p_offset"?: number,"p_options"?: Json,"p_price_max"?: number,"p_price_min"?: number,"p_query"?: string,"p_sort"?: string }; Returns: Json
                           },
"catalog_sitemap":
{ Args: Record<PropertyKey, never>; Returns: Json
                           },
"checkout_attach_payment":
{ Args: { "p_access_token": string,"p_order_id": string,"p_provider_ref": string }; Returns: string
                           },
"checkout_quote":
{ Args: { "p_address"?: Json,"p_address_id"?: string,"p_cart_token"?: string,"p_contact"?: Json,"p_delivery_method_id"?: string,"p_delivery_slot_id"?: string,"p_discount_code"?: string,"p_pickup_location_id"?: string }; Returns: Json
                           },
"get_available_delivery_methods":
{ Args: { "p_address_id": string,"p_cart_id"?: string,"p_profile_id": string }; Returns: Json
                           },
"hook_before_user_created":
{ Args: { "event": Json }; Returns: Json
                           },
"hook_custom_access_token":
{ Args: { "event": Json }; Returns: Json
                           },
"order_lookup":
{ Args: { "p_access_token": string,"p_order_id": string }; Returns: Json
                           },
"place_order":
{ Args: { "p_address"?: Json,"p_address_id"?: string,"p_cart_token"?: string,"p_contact"?: Json,"p_customer_note"?: string,"p_delivery_method_id": string,"p_delivery_slot_id"?: string,"p_discount_code"?: string,"p_expected_total_cents": number,"p_idempotency_key": string,"p_payment_provider": string,"p_pickup_location_id"?: string }; Returns: Json
                           },
"product_availability":
{ Args: { "p_product_id": string }; Returns: Json
                           },
"revalidation_queue_ack":
{ Args: { "p_msg_ids": (number)[] }; Returns: undefined
                           },
"revalidation_queue_dead_letter":
{ Args: { "p_msg_ids": (number)[] }; Returns: undefined
                           },
"revalidation_queue_read":
{ Args: { "p_qty"?: number,"p_visibility_seconds"?: number }; Returns: {
              "msg_id": number,"read_ct": number,"request_id": string,"tags": (string)[]
            }[]
                           },
"revalidation_queue_retry":
{ Args: { "p_delay_seconds": number,"p_msg_ids": (number)[] }; Returns: undefined
                           },
"search_suggestions":
{ Args: { "p_limit"?: number,"p_query": string }; Returns: Json
                           },
"staff_record_login":
{ Args: Record<PropertyKey, never>; Returns: undefined
                           },
"webhook_ingest":
{ Args: { "p_event_id": string,"p_payload": Json,"p_provider": string,"p_type": string }; Returns: Json
                           }
          }
          Enums: {
            "content_block_type": "banner"|"home_section"|"page","delivery_type": "standard"|"express"|"same_day"|"scheduled"|"pickup"|"local_courier"|"freight"|"custom","discount_type": "percent"|"fixed"|"free_shipping"|"bxgy","fulfillment_status": "unfulfilled"|"packed"|"shipped"|"delivered"|"ready_for_pickup"|"picked_up"|"returned"|"cancelled","notification_channel": "email"|"sms","order_status": "pending"|"confirmed"|"processing"|"completed"|"cancelled","payment_record_status": "pending"|"requires_action"|"authorized"|"succeeded"|"failed"|"cancelled"|"refunded"|"partially_refunded","payment_status": "pending"|"authorized"|"paid"|"partially_refunded"|"refunded"|"failed"|"voided","product_status": "draft"|"active"|"archived","profile_status": "active"|"blocked","refund_status": "pending"|"succeeded"|"failed","return_status": "requested"|"approved"|"rejected"|"received"|"completed"|"cancelled"
          }
          CompositeTypes: {
            [_ in never]: never
          }
        }
}

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
  ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
      Row: infer R
    }
    ? R
    : never
  : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Insert: infer I
    }
    ? I
    : never
  : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
  ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
      Update: infer U
    }
    ? U
    : never
  : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
  ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
  : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
  ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
  : never

export const Constants = {
  "public": {
          Enums: {
            "content_block_type": ["banner", "home_section", "page"],"delivery_type": ["standard", "express", "same_day", "scheduled", "pickup", "local_courier", "freight", "custom"],"discount_type": ["percent", "fixed", "free_shipping", "bxgy"],"fulfillment_status": ["unfulfilled", "packed", "shipped", "delivered", "ready_for_pickup", "picked_up", "returned", "cancelled"],"notification_channel": ["email", "sms"],"order_status": ["pending", "confirmed", "processing", "completed", "cancelled"],"payment_record_status": ["pending", "requires_action", "authorized", "succeeded", "failed", "cancelled", "refunded", "partially_refunded"],"payment_status": ["pending", "authorized", "paid", "partially_refunded", "refunded", "failed", "voided"],"product_status": ["draft", "active", "archived"],"profile_status": ["active", "blocked"],"refund_status": ["pending", "succeeded", "failed"],"return_status": ["requested", "approved", "rejected", "received", "completed", "cancelled"]
          }
        }
} as const
