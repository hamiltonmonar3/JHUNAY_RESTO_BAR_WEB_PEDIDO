import { Injectable, inject } from '@angular/core';
import { SupabaseService } from '../../core/supabase/supabase.service';

export interface MenuCategory {
  id: number;
  name: string;
  description: string | null;
  is_available_for_orders: boolean;
  is_visible_in_digital_menu: boolean;
}

export interface MenuProduct {
  id: number;
  category_id: number;
  name: string;
  description: string | null;
  price: number;
  image_url: string | null;
  is_available: boolean;
  is_visible_in_digital_menu: boolean;
  top_viewer: boolean;
  track_stock: boolean;
  current_stock: number;
  min_stock: number;
}

export interface MenuPromotion {
  id: number;
  name: string;
  description: string | null;
  price: number | null;
  image_url: string | null;
  promo_days: number[];
  is_active: boolean;
  is_visible: boolean;
}

@Injectable({ providedIn: 'root' })
export class MenuService {
  private readonly supabase = inject(SupabaseService);

  async listCategories(): Promise<MenuCategory[]> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('categories')
      .select('id, name, description, is_available_for_orders, is_visible_in_digital_menu')
      .order('name');
    if (error) throw error;
    return data as unknown as MenuCategory[];
  }

  async listProducts(): Promise<MenuProduct[]> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('products')
      .select('id, category_id, name, description, price, image_url, is_available, is_visible_in_digital_menu, top_viewer, track_stock, current_stock, min_stock')
      .order('name');
    if (error) throw error;
    const products = data as unknown as MenuProduct[];
    return (products ?? []).map((product) => ({
      ...product,
      price: Number(product.price),
      current_stock: Number(product.current_stock ?? 0),
      min_stock: Number(product.min_stock ?? 0),
    }));
  }

  async saveCategory(input: {
    id: number | null;
    name: string;
    description: string;
    is_available_for_orders: boolean;
    is_visible_in_digital_menu: boolean;
  }): Promise<void> {
    const client = this.requireClient();
    const values = {
      name: input.name.trim(),
      description: input.description.trim() || null,
      is_available_for_orders: input.is_available_for_orders,
      is_visible_in_digital_menu: input.is_visible_in_digital_menu,
    };
    const { error } = input.id
      ? await client.from('categories').update(values).eq('id', input.id)
      : await client.from('categories').insert(values);
    if (error) throw error;
  }

  async deleteCategory(id: number): Promise<void> {
    const { error } = await this.requireClient().from('categories').delete().eq('id', id);
    if (error) throw error;
  }

  async saveProduct(input: Omit<MenuProduct, 'id'> & { id: number | null }): Promise<void> {
    const client = this.requireClient();
    const values = {
      category_id: input.category_id,
      name: input.name.trim(),
      description: input.description?.trim() || null,
      price: input.price,
      image_url: input.image_url?.trim() || null,
      is_available: input.is_available,
      is_visible_in_digital_menu: input.is_visible_in_digital_menu,
      top_viewer: input.top_viewer,
      track_stock: input.track_stock,
      min_stock: input.min_stock,
    };
    const { error } = input.id
      ? await client.from('products').update(values).eq('id', input.id)
      : await client.from('products').insert(values);
    if (error) throw error;
  }

  async deleteProduct(id: number): Promise<void> {
    const { error } = await this.requireClient().from('products').delete().eq('id', id);
    if (error) throw error;
  }

  async listPromotions(): Promise<MenuPromotion[]> {
    const client = this.requireClient();
    const { data, error } = await client
      .from('promotions')
      .select('id, name, description, price, image_url, promo_days, is_active, is_visible')
      .order('id', { ascending: false });
    if (error) throw error;
    const promotions = data as unknown as MenuPromotion[];
    return (promotions ?? []).map((promotion) => ({
      ...promotion,
      price: promotion.price === null ? null : Number(promotion.price),
      promo_days: (promotion.promo_days ?? []).map(Number),
    }));
  }

  async savePromotion(input: Omit<MenuPromotion, 'id'> & { id: number | null }): Promise<void> {
    const client = this.requireClient();
    const values = {
      name: input.name.trim(),
      description: input.description?.trim() || null,
      price: input.price,
      image_url: input.image_url?.trim() || null,
      promo_days: input.promo_days,
      is_active: input.is_active,
      is_visible: input.is_visible,
      discount_type: 'fixed',
      discount_value: input.price,
      product_id: null,
      category_id: null,
      start_date: null,
      end_date: null,
    };
    const { error } = input.id
      ? await client.from('promotions').update(values).eq('id', input.id)
      : await client.from('promotions').insert(values);
    if (error) throw error;
  }

  async deletePromotion(id: number): Promise<void> {
    const { error } = await this.requireClient().from('promotions').delete().eq('id', id);
    if (error) throw error;
  }

  private requireClient() {
    const client = this.supabase.client;
    if (!client) throw new Error('Configura Supabase para consultar o administrar el menú.');
    return client;
  }
}