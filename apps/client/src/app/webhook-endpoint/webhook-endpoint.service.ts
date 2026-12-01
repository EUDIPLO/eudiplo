import { Injectable } from '@angular/core';
import {
  WebhookEndpointEntity,
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
  type WebhookEndpointDeliveryDto,
  type WebhookEndpointResumeDto,
  type WebhookEventControllerListData,
  type WebhookEventDto,
  type WebhookEventPageDto,
  webhookEndpointControllerGetAll,
  webhookEndpointControllerGetById,
  webhookEndpointControllerCreate,
  webhookEndpointControllerUpdate,
  webhookEndpointControllerDelete,
  webhookEndpointDeliveryControllerDelivery,
  webhookEndpointDeliveryControllerResume,
  webhookEndpointDeliveryControllerRotateSigningSecret,
  webhookEventControllerList,
  webhookEventControllerRedeliver,
} from '@eudiplo/sdk-core';

@Injectable({
  providedIn: 'root',
})
export class WebhookEndpointService {
  async getAll(): Promise<WebhookEndpointEntity[]> {
    const response = await webhookEndpointControllerGetAll();
    return (response.data as WebhookEndpointEntity[]) || [];
  }

  async getById(id: string): Promise<WebhookEndpointEntity> {
    const response = await webhookEndpointControllerGetById({ path: { id } });
    return response.data as WebhookEndpointEntity;
  }

  async create(dto: CreateWebhookEndpointDto): Promise<any> {
    return webhookEndpointControllerCreate({ body: dto });
  }

  async update(id: string, dto: UpdateWebhookEndpointDto): Promise<any> {
    return webhookEndpointControllerUpdate({ path: { id }, body: dto });
  }

  async delete(id: string): Promise<void> {
    await webhookEndpointControllerDelete({ path: { id } });
  }

  /** Whether deliveries are signed, whether the endpoint is paused and its event counts. */
  async getDelivery(id: string): Promise<WebhookEndpointDeliveryDto> {
    const response = await webhookEndpointDeliveryControllerDelivery({ path: { id } });
    return response.data as WebhookEndpointDeliveryDto;
  }

  /** Makes the endpoint's failed and waiting events pending again. */
  async resume(id: string): Promise<WebhookEndpointResumeDto> {
    const response = await webhookEndpointDeliveryControllerResume({ path: { id } });
    return response.data as WebhookEndpointResumeDto;
  }

  /** Generates a signing secret, which replaces the old one at once; returned only here. */
  async rotateSigningSecret(id: string): Promise<string> {
    const response = await webhookEndpointDeliveryControllerRotateSigningSecret({ path: { id } });
    return response.data!.signingSecret;
  }

  /**
   * The tenant's webhook events with a sequence greater than `after`, oldest
   * first, of one endpoint or delivery status when the filter names them.
   */
  async listEvents(
    after: number,
    filter: NonNullable<WebhookEventControllerListData['query']> = {}
  ): Promise<WebhookEventPageDto> {
    const response = await webhookEventControllerList({ query: { ...filter, after } });
    return response.data as WebhookEventPageDto;
  }

  /** Makes the event pending again and sends it before its webhook's later pending events. */
  async redeliver(eventId: string): Promise<WebhookEventDto> {
    const response = await webhookEventControllerRedeliver({ path: { id: eventId } });
    return response.data as WebhookEventDto;
  }
}
